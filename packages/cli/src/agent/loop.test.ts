// SPDX-License-Identifier: MIT

/**
 * The loop, against a real ingest endpoint on 127.0.0.1 and a fake clock.
 * Nothing here spawns a process: the point is to see the decisions.
 */
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Snapshot } from '@mihari/cloudmap';
import { fingerprint, headersFromWire, verify } from '@mihari/cloudmap/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { authError } from '../errors.js';
import { resolveSigningKey } from '../push/credentials.js';
import type { SigningIdentity } from '../push/credentials.js';
import { fixture, startFakeIngest } from '../testing.js';
import type { FakeIngest, IngestResponder, RecordedRequest } from '../testing.js';
import { PENDING_DELAY_MS } from './backoff.js';
import type { Discovery } from './discovery.js';
import { agentOptions, CONFIG, failingAfterFirst, loopHarness, ok, ROTATED_SEED, SEED, SOURCE_ID } from './loop-testing.js';
import { KEY_REFUSED_DELAY_MS, runAgent, verdictFor } from './loop.js';

let ingest: FakeIngest | undefined;
let key: SigningIdentity;
let base: Snapshot;

beforeEach(async () => {
  key = await resolveSigningKey({ keyEnv: 'UNUSED', seed: SEED });
  base = validateSnapshot(JSON.parse(await readFile(fixture('snapshots/aws-small.json'), 'utf8')));
});
afterEach(async () => {
  await ingest?.close();
  ingest = undefined;
});

const harness = () => loopHarness(base);
const options = (discovery: Discovery, maxCycles: number) => agentOptions(ingest?.url ?? '', key, discovery, maxCycles);

const withoutOne = (snapshot: Snapshot): Snapshot => ({ ...snapshot, id: `${snapshot.id.slice(0, 63)}${snapshot.id.endsWith('a') ? 'b' : 'a'}`, resources: snapshot.resources.slice(1) });

describe('runAgent', () => {
  it('says hello before it pushes anything, and signs every message', async () => {
    ingest = await startFakeIngest(ok);
    const { deps, discovery } = harness();
    const summary = await runAgent(options(discovery, 1), deps);

    expect(summary.pushes).toBe(1);
    const routes = ingest.requests.map((request) => request.route);
    expect(routes.indexOf('hello')).toBeLessThan(routes.indexOf('snapshots'));
    expect(routes[0]).toMatch(/^config/);

    for (const request of ingest.requests.filter((entry) => entry.method === 'POST')) {
      const headers = headersFromWire((name) => request.headers[name.toLowerCase()]);
      expect(headers.agent).toBe(await fingerprint(headers.publicKey));
      const signature = request.headers['x-cloudmap-signature'] ?? '';
      expect(await verify({ sourceId: SOURCE_ID, headers, bodyBytes: new Uint8Array(request.body) }, signature, headers.publicKey)).toBe(true);
    }
  });

  it('adopts the server lastSeq instead of recording a discarded push as a success', async () => {
    // A host whose clock ran ahead and was then corrected (NTP, VM snapshot
    // restore) derives a seq the server has already passed. The server answers
    // 202 { accepted: false, lastSeq } — a 2xx it did not act on. Treating that
    // as a push would record lastHash, downgrade every later cycle to a
    // heartbeat, and freeze the map while the log claims success.
    const AHEAD = 4_000_000_000;
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: false, lastSeq: AHEAD, config: CONFIG } }
        : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();
    const summary = await runAgent(options(discovery, 2), deps);

    expect(summary.pushes).toBe(0);
    expect(probe.out()).not.toContain('pushed seq');
    expect(probe.err()).toContain('server did not accept seq');

    const seqs = ingest.on('snapshots').map((request) => Number.parseInt(request.headers['x-cloudmap-seq'] ?? '0', 10));
    expect(seqs).toHaveLength(2);
    expect(seqs[1]).toBeGreaterThan(AHEAD);
  });

  it('takes its interval from the configuration the server returns', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: true, config: { ...CONFIG, fullIntervalMin: 5 } } }
        : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();
    await runAgent(options(discovery, 2), deps);
    expect(probe.delays[0]).toBe(5 * 60_000);
  });

  it('writes nothing when the estate has not changed, and pushes again when it has', async () => {
    ingest = await startFakeIngest(ok);
    const { deps, discovery, probe } = harness();
    const summary = await runAgent(options(discovery, 2), deps);

    expect(summary.pushes).toBe(1);
    expect(summary.heartbeats).toBe(1);
    expect(ingest.on('snapshots')).toHaveLength(1);
    expect(probe.err()).toMatch(/unchanged/);

    probe.setSnapshot(withoutOne(base));
    const again = await runAgent(options(discovery, 1), deps);
    expect(again.pushes).toBe(1);
  });

  it('re-sends hello when the server says it does not know this agent', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots' && !earlier.some((entry) => entry.route === 'snapshots')
        ? { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } }
        : ok(request, earlier),
    );
    const { deps, discovery } = harness();
    const summary = await runAgent(options(discovery, 2), deps);
    expect(ingest.on('hello').length).toBeGreaterThanOrEqual(2);
    expect(summary.pushes).toBe(1);
  });

  it('says hello again at once when a push is answered HELLO_REQUIRED, rather than an interval later', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots' && !earlier.some((entry) => entry.route === 'snapshots')
        ? { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } }
        : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 1), deps);

    expect(summary.pushes).toBe(1);
    expect(ingest.on('hello')).toHaveLength(2);
    expect(ingest.on('snapshots')).toHaveLength(2);
    expect(probe.discoveries()).toBe(1);
  });

  it('asks once, not in a loop, of a server that keeps answering HELLO_REQUIRED', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots' ? { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } } : ok(request, earlier),
    );
    const { deps, discovery } = harness();

    const summary = await runAgent(options(discovery, 1), deps);

    expect(summary).toMatchObject({ pushes: 0, exitCode: 5 });
    expect(ingest.on('hello')).toHaveLength(2);
    expect(ingest.on('snapshots')).toHaveLength(2);
  });

  it('sends nothing more when the hello it was asked for is refused', async () => {
    ingest = await startFakeIngest((request, earlier) => {
      if (request.route === 'snapshots') return { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } };
      return request.route === 'hello' && earlier.some((entry) => entry.route === 'hello')
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : ok(request, earlier);
    });
    const { deps, discovery } = harness();

    const summary = await runAgent(options(discovery, 1), deps);

    expect(summary).toMatchObject({ pushes: 0, exitCode: 5 });
    expect(ingest.on('snapshots')).toHaveLength(1);
  });

  /**
   * A server on which the key was rotated beside the running agent once
   * `rotation.done` is set: the old agent id is an unknown pair for every
   * message, and its hello is refused.
   */
  const rotatedBeside =
    (rotation: { done: boolean }): IngestResponder =>
    (request, earlier) => {
      const old = rotation.done && request.headers['x-cloudmap-agent'] === key.agentId;
      if (!old || request.route.startsWith('config')) return ok(request, earlier);
      return request.route === 'hello'
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } };
    };

  it('takes a key rotated beside it at its very next push', async () => {
    const rotated = await resolveSigningKey({ keyEnv: 'UNUSED', seed: ROTATED_SEED });
    const rotation = { done: false };
    ingest = await startFakeIngest(rotatedBeside(rotation));
    const { deps, discovery, probe } = harness();
    const sleeping = {
      ...deps,
      // Between the two cycles: the rotation, and a change to push.
      sleep: (ms: number) => {
        rotation.done = true;
        probe.setSnapshot(withoutOne(base));
        return deps.sleep(ms);
      },
    };

    const summary = await runAgent({ ...options(discovery, 2), reloadKey: () => Promise.resolve(rotated) }, sleeping);

    expect(summary.pushes).toBe(2);
    expect(ingest.on('snapshots').at(-1)?.headers['x-cloudmap-agent']).toBe(rotated.agentId);
  });

  it('takes a key rotated beside it at its very next heartbeat, when the estate did not change', async () => {
    const rotated = await resolveSigningKey({ keyEnv: 'UNUSED', seed: ROTATED_SEED });
    const rotation = { done: false };
    ingest = await startFakeIngest(rotatedBeside(rotation));
    const { deps, discovery } = harness();
    const sleeping = {
      ...deps,
      sleep: (ms: number) => {
        rotation.done = true;
        return deps.sleep(ms);
      },
    };

    const summary = await runAgent({ ...options(discovery, 2), reloadKey: () => Promise.resolve(rotated) }, sleeping);

    expect(summary).toMatchObject({ pushes: 1, heartbeats: 1 });
    expect(ingest.on('heartbeat').at(-1)?.headers['x-cloudmap-agent']).toBe(rotated.agentId);
  });

  it('stops on AGENT_KEY_MISMATCH instead of retrying a key the server rejected', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots'
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : ok(request, earlier),
    );
    const { deps, discovery } = harness();
    await expect(runAgent(options(discovery, 2), deps)).rejects.toThrow(/AGENT_KEY_MISMATCH/);
  });

  /** A server on which the scope is pinned to another key than `refused`. */
  const pinnedToAnotherKey =
    (refused: (request: RecordedRequest) => boolean): IngestResponder =>
    (request, earlier) =>
      request.route === 'hello' && refused(request)
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : ok(request, earlier);

  it('waits on a refused key instead of exiting: it says which fingerprint to arm, and discovers nothing while it waits', async () => {
    ingest = await startFakeIngest(pinnedToAnotherKey(() => true));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary).toMatchObject({ cycles: 3, pushes: 0, exitCode: 5 });
    expect(ingest.on('hello')).toHaveLength(3);
    expect(probe.discoveries()).toBe(1);
    expect(probe.delays).toEqual([KEY_REFUSED_DELAY_MS, KEY_REFUSED_DELAY_MS]);
    expect(probe.out()).toContain(`Fingerprint: ${key.agentId.toUpperCase()}`);
    // What the server asks for, and what to do about it.
    expect(probe.err()).toContain('hello answered 409 AGENT_KEY_MISMATCH: pinned to another key');
    expect(probe.err()).toMatch(/Arm next key.*or rejects the source/);
    expect(ingest.on('snapshots')).toHaveLength(0);
  });

  it('pushes as soon as the key it waits with is armed', async () => {
    let hellos = 0;
    ingest = await startFakeIngest(
      pinnedToAnotherKey(() => {
        hellos += 1;
        return hellos <= 2;
      }),
    );
    const { deps, discovery } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary).toMatchObject({ pushes: 1, exitCode: 0 });
    expect(ingest.on('snapshots')).toHaveLength(1);
  });

  it('takes the key its store holds now when the one it started with is refused: a rotation needs no restart', async () => {
    const rotated = await resolveSigningKey({ keyEnv: 'UNUSED', seed: ROTATED_SEED });
    ingest = await startFakeIngest(pinnedToAnotherKey((request) => request.headers['x-cloudmap-agent'] === key.agentId));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent({ ...options(discovery, 2), reloadKey: () => Promise.resolve(rotated) }, deps);

    expect(summary).toMatchObject({ pushes: 1, heartbeats: 1, exitCode: 0 });
    const [chunk] = ingest.on('snapshots');
    const headers = headersFromWire((name) => chunk?.headers[name.toLowerCase()]);
    expect(headers.agent).toBe(rotated.agentId);
    expect(headers.publicKey).toBe(rotated.publicKey);
    const input = { sourceId: SOURCE_ID, headers, bodyBytes: new Uint8Array(chunk?.body ?? Buffer.alloc(0)) };
    expect(await verify(input, chunk?.headers['x-cloudmap-signature'] ?? '', rotated.publicKey)).toBe(true);
    // What is signed names the same agent as the headers: the envelope, and the heartbeat after it.
    const envelope = JSON.parse(gunzipSync(chunk?.body ?? Buffer.alloc(0)).toString('utf8')) as { agent: { id: string } };
    expect(envelope.agent.id).toBe(rotated.agentId);
    const heartbeat = JSON.parse(ingest.on('heartbeat')[0]?.body.toString('utf8') ?? '{}') as { agent: { id: string } };
    expect(heartbeat.agent.id).toBe(rotated.agentId);
    const hellos = ingest.on('hello').map((request) => (JSON.parse(request.body.toString('utf8')) as { agent: { id: string } }).agent.id);
    expect(hellos).toEqual([key.agentId, rotated.agentId]);
    expect(probe.err()).toContain(rotated.agentId.toUpperCase());
    expect(`${probe.out()}${probe.err()}`).not.toContain(ROTATED_SEED);
  });

  it('keeps waiting when its store still holds the key that was refused', async () => {
    ingest = await startFakeIngest(pinnedToAnotherKey(() => true));
    const { deps, discovery } = harness();
    let reads = 0;

    const summary = await runAgent(
      {
        ...options(discovery, 2),
        reloadKey: () => {
          reads += 1;
          return Promise.resolve(key);
        },
      },
      deps,
    );

    expect(summary).toMatchObject({ pushes: 0, exitCode: 5 });
    // One hello a cycle: the same key is not sent twice in a row.
    expect(ingest.on('hello')).toHaveLength(2);
    expect(reads).toBe(2);
  });

  it('waits with the current key when its store cannot be read, and says why', async () => {
    ingest = await startFakeIngest(pinnedToAnotherKey(() => true));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent({ ...options(discovery, 2), reloadKey: () => Promise.reject(authError('E_KEY_SECRET_FORBIDDEN', 'not allowed to read the Secret')) }, deps);

    expect(summary).toMatchObject({ cycles: 2, pushes: 0, exitCode: 5 });
    expect(ingest.on('hello')).toHaveLength(2);
    expect(probe.discoveries()).toBe(1);
    expect(probe.err()).toMatch(/could not be read again: not allowed to read the Secret/);
    expect(probe.out()).toContain(`Fingerprint: ${key.agentId.toUpperCase()}`);
  });

  it('reads its store once a cycle, even one that never holds the same key twice', async () => {
    ingest = await startFakeIngest(pinnedToAnotherKey(() => true));
    const { deps, discovery } = harness();
    const others = [ROTATED_SEED, 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8='];
    let reads = 0;

    await runAgent(
      {
        ...options(discovery, 1),
        reloadKey: async () => {
          const seed = others[reads % others.length] ?? ROTATED_SEED;
          reads += 1;
          return await resolveSigningKey({ keyEnv: 'UNUSED', seed });
        },
      },
      deps,
    );

    expect(reads).toBe(1);
    expect(ingest.on('hello')).toHaveLength(2);
  });

  it('forgets the refusal once the key is taken, even if the discovery that follows fails', async () => {
    let hellos = 0;
    ingest = await startFakeIngest(
      pinnedToAnotherKey(() => {
        hellos += 1;
        return hellos === 1;
      }),
    );
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(failingAfterFirst(discovery), 4), deps);

    // One hello refused, one taken, none after: the failure is the discovery's, and it backs off.
    expect(ingest.on('hello')).toHaveLength(2);
    expect(probe.delays[0]).toBe(KEY_REFUSED_DELAY_MS);
    expect(probe.delays.slice(1)).not.toContain(KEY_REFUSED_DELAY_MS);
    expect(probe.delays[2]).toBeGreaterThan(probe.delays[1] ?? 0);
    expect(summary.exitCode).toBe(1);
  });

  it.each([
    [429, 'RATE_LIMITED', 5],
    [402, 'QUOTA', 5],
    [503, 'UNAVAILABLE', 1],
  ] as const)('backs off when hello is answered %i, without discovering again, and does not end as a success', async (status, code, exitCode) => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' ? { status, body: { error: { code, message: 'later' } } } : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary).toMatchObject({ cycles: 3, pushes: 0, exitCode });
    expect(ingest.on('hello')).toHaveLength(3);
    expect(probe.discoveries()).toBe(1);
    expect(probe.delays[1]).toBeGreaterThan(probe.delays[0] ?? 0);
    expect(probe.err()).toContain(`hello answered ${String(status)}`);
  });

  it('backs off too for a scope the server does not know yet, which it calls pending', async () => {
    ingest = await startFakeIngest((request, earlier) => {
      if (request.route === 'hello') return { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'later' } } };
      return request.route.startsWith('config') ? { status: 200, body: { sourceId: SOURCE_ID, config: { ...CONFIG, scopeStatus: 'pending' } } } : ok(request, earlier);
    });
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 4), deps);

    expect(probe.delays).toHaveLength(3);
    expect(probe.delays).not.toContain(PENDING_DELAY_MS);
    expect(probe.delays[1]).toBeGreaterThan(probe.delays[0] ?? 0);
    expect(probe.delays[2]).toBeGreaterThan(probe.delays[1] ?? 0);
    // No scope exists: nobody has anything to approve.
    expect(probe.err()).not.toMatch(/pending approval/);
  });

  it.each([
    [429, 5],
    [503, 1],
  ] as const)('does not count a heartbeat answered %i, nor end on it as a success', async (status, exitCode) => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'heartbeat' ? { status, body: { error: { code: 'LATER', message: 'later' } } } : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    expect(await runAgent(options(discovery, 2), deps)).toMatchObject({ pushes: 1, heartbeats: 0, exitCode });
    expect(probe.err()).toContain(`heartbeat answered ${String(status)}`);
  });

  it('pushes, and ends as a success, once a hello that was put off is taken', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' && !earlier.some((entry) => entry.route === 'hello')
        ? { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'later' } } }
        : ok(request, earlier),
    );
    const { deps, discovery } = harness();

    expect(await runAgent(options(discovery, 2), deps)).toMatchObject({ pushes: 1, exitCode: 0 });
  });

  it.each([
    ['is rate limited', { status: 429, body: { error: { code: 'BYTE_BUDGET', message: 'daily budget exhausted' } } }, 5],
    ['is not accepted', { status: 202, body: { sourceId: SOURCE_ID, accepted: false, lastSeq: 9, config: CONFIG } }, 5],
    ['meets a server that is down', { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'later' } } }, 1],
  ] as const)('does not end as a success when its last push %s', async (_what, response, exitCode) => {
    ingest = await startFakeIngest((request, earlier) => (request.route === 'snapshots' ? response : ok(request, earlier)));
    const { deps, discovery } = harness();

    expect(await runAgent(options(discovery, 1), deps)).toMatchObject({ pushes: 0, exitCode });
  });

  it('still stops when hello is refused for its credentials', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' ? { status: 401, body: { error: { code: 'BAD_SIGNATURE', message: 'not the pinned key' } } } : ok(request, earlier),
    );
    const { deps, discovery } = harness();

    await expect(runAgent(options(discovery, 2), deps)).rejects.toThrow(/hello answered 401/);
  });

  it('tells an answer to wait out from one to stop on', () => {
    expect(verdictFor({ status: 522, body: undefined })).toBe('retry');
    expect(verdictFor({ status: 402, body: undefined })).toBe('retry');
    expect(verdictFor({ status: 429, body: undefined })).toBe('retry');
    expect(verdictFor({ status: 401, body: undefined })).toBe('fatal');
  });

  it('stops when the scope was disabled', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: true, config: { ...CONFIG, scopeStatus: 'disabled' } } }
        : ok(request, earlier),
    );
    const { deps, discovery } = harness();
    const summary = await runAgent(options(discovery, 5), deps);
    expect(summary.cycles).toBe(1);
    expect(summary.exitCode).toBe(5);
  });

  it('truncates to the cap the server sent instead of making it refuse the push', async () => {
    const capped = { ...CONFIG, maxResources: 2, scopeStatus: 'quota' as const };
    ingest = await startFakeIngest((request) =>
      request.route === 'snapshots'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: true, config: capped } }
        : { status: 200, body: { sourceId: SOURCE_ID, config: capped } },
    );
    const { deps, discovery, probe } = harness();
    await runAgent(options(discovery, 1), deps);
    expect(probe.err()).toMatch(/server cap: \d+ resource\(s\) left out/);
  });

  it('uses a strictly increasing sequence number, derived from the clock', async () => {
    ingest = await startFakeIngest(ok);
    const { deps, discovery, probe } = harness();
    await runAgent(options(discovery, 1), deps);
    probe.setSnapshot(withoutOne(base));
    await runAgent(options(discovery, 1), deps);

    const seqs = ingest.on('snapshots').map((request: RecordedRequest) => Number(request.headers['x-cloudmap-seq']));
    expect(seqs).toHaveLength(2);
    expect(seqs[1]).toBeGreaterThan(seqs[0] ?? 0);
  });

  it('never writes the signing seed, whatever happens', async () => {
    ingest = await startFakeIngest(ok);
    const { deps, discovery, probe } = harness();
    await runAgent(options(discovery, 2), deps);
    expect(`${probe.out()}${probe.err()}`).not.toContain(SEED);
    expect(JSON.stringify(ingest.requests.map((request) => request.headers))).not.toContain(SEED);
  });
});
