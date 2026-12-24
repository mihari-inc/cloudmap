// SPDX-License-Identifier: MIT

/**
 * The loop while its scope waits for somebody: what it asks, how often, and
 * what it does with the answer. Against a real ingest endpoint on 127.0.0.1 and
 * a fake clock, like `loop.test.ts`.
 */
import { readFile } from 'node:fs/promises';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Snapshot } from '@mihari/cloudmap';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveSigningKey } from '../push/credentials.js';
import type { SigningIdentity } from '../push/credentials.js';
import { fixture, startFakeIngest } from '../testing.js';
import type { FakeIngest, IngestResponder, RecordedRequest } from '../testing.js';
import { DEFAULT_BASE_DELAY_MS, PENDING_DELAY_MS } from './backoff.js';
import type { Discovery } from './discovery.js';
import { agentOptions, CONFIG, failingAfterFirst, loopHarness, ok, ROTATED_SEED, SEED, SOURCE_ID } from './loop-testing.js';
import { KEY_REFUSED_DELAY_MS, runAgent } from './loop.js';
import type { AgentDeps } from './loop.js';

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

describe('runAgent, on a scope that waits for approval', () => {
  it('prints the fingerprint and backs off on a pending scope instead of spinning', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: false, config: { ...CONFIG, scopeStatus: 'pending' } } }
        : request.route.startsWith('config')
          ? { status: 200, body: { sourceId: SOURCE_ID, config: { ...CONFIG, scopeStatus: 'pending' } } }
          : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();
    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary.pushes).toBe(0);
    expect(ingest.on('snapshots')).toHaveLength(0);
    // Said once: the wait is minutes or days long, and the log is where the fingerprint is looked up.
    expect(probe.out().match(/Fingerprint: [A-Z2-7]{4}(-[A-Z2-7]{4}){7}/g)).toHaveLength(1);
    expect(summary.exitCode).toBe(0);
    expect(probe.discoveries()).toBe(1);
    expect(probe.delays).toEqual([PENDING_DELAY_MS, PENDING_DELAY_MS]);
  });

  /** A server on which the scope waits for approval until `hellos` were said, and then takes pushes. */
  const settledAfter =
    (hellos: number, status: 'active' | 'quota'): IngestResponder =>
    (request, earlier) => {
      const said = earlier.filter((entry) => entry.route === 'hello').length + (request.route === 'hello' ? 1 : 0);
      if (request.route === 'config') return { status: 200, body: { sourceId: SOURCE_ID, config: { ...CONFIG, scopeStatus: 'pending' } } };
      const answer = said > hellos ? ok(request, earlier) : { status: 202, body: { sourceId: SOURCE_ID, accepted: false } };
      return { status: answer.status, body: { ...(answer.body as object), config: { ...CONFIG, scopeStatus: said > hellos ? status : 'pending' } } };
    };

  it.each(['active', 'quota'] as const)('pushes in the cycle that sees the approval (%s), not a server interval later', async (status) => {
    ingest = await startFakeIngest(settledAfter(2, status));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary).toMatchObject({ cycles: 3, pushes: 1, exitCode: 0 });
    // Every wait was a wait for the approval; none is the hour CONFIG asks for.
    expect(probe.delays).toEqual([PENDING_DELAY_MS, PENDING_DELAY_MS]);
    // One discovery to introduce the scope, one for what is pushed.
    expect(probe.discoveries()).toBe(2);
    expect(ingest.requests.map((request) => request.route)).toEqual(['config', 'hello', 'hello', 'hello', 'snapshots']);
  });

  it('backs off when the discovery that follows the approval fails, instead of reading the estate at every poll', async () => {
    ingest = await startFakeIngest(settledAfter(1, 'active'));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(failingAfterFirst(discovery), 4), deps);

    expect(summary).toMatchObject({ pushes: 0, exitCode: 1 });
    expect(probe.delays[0]).toBe(PENDING_DELAY_MS);
    expect(probe.delays.slice(1)).not.toContain(PENDING_DELAY_MS);
    expect(probe.delays[2]).toBeGreaterThan(probe.delays[1] ?? 0);
    // Approved once is approved: what is retried is the push, not the question.
    expect(ingest.on('hello')).toHaveLength(2);
  });

  it('starts its back-off over once the scope is approved, whatever the wait went through before', async () => {
    // The first hello introduces the scope; the next three find the server down.
    const approved = settledAfter(4, 'active');
    ingest = await startFakeIngest((request, earlier) => {
      const said = earlier.filter((entry) => entry.route === 'hello').length;
      return request.route === 'hello' && said >= 1 && said <= 3 ? { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'later' } } } : approved(request, earlier);
    });
    const { deps, discovery, probe } = harness();

    await runAgent(options(failingAfterFirst(discovery), 7), deps);

    // A wait for the approval, three steps of the server being down, then the first two of a new back-off.
    const steps = [1, 2, 4, 1, 2].map((step) => step * DEFAULT_BASE_DELAY_MS);
    expect(probe.delays).toEqual([PENDING_DELAY_MS, ...steps]);
  });

  it('starts its back-off from the first "later", not from the failures it waited through', async () => {
    // Introduced, then unreachable three times (a 404 fails a cycle like a refused connection does), then put off once.
    const answers = [undefined, 404, 404, 404, 503] as const;
    ingest = await startFakeIngest((request, earlier) => {
      const status = request.route === 'hello' ? answers[earlier.filter((entry) => entry.route === 'hello').length] : undefined;
      return status === undefined ? settledAfter(5, 'active')(request, earlier) : { status, body: { error: { code: 'UNAVAILABLE', message: 'later' } } };
    });
    const { deps, discovery, probe } = harness();

    expect(await runAgent(options(discovery, 6), deps)).toMatchObject({ pushes: 1, exitCode: 0 });

    expect(probe.delays).toEqual([PENDING_DELAY_MS, PENDING_DELAY_MS, PENDING_DELAY_MS, PENDING_DELAY_MS, DEFAULT_BASE_DELAY_MS]);
  });

  it('says its fingerprint once for one wait, even when the server puts it off in between', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' && earlier.filter((entry) => entry.route === 'hello').length % 2 === 1
        ? { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'later' } } }
        : settledAfter(9, 'active')(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 5), deps);

    expect(probe.out().match(/Fingerprint: /g)).toHaveLength(1);
    expect(probe.err().match(/The scope is pending/g)).toHaveLength(1);
  });

  it('asks for the approval again once its key is no longer refused', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' && earlier.filter((entry) => entry.route === 'hello').length === 1
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : settledAfter(9, 'active')(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 4), deps);

    // Pending, refused, then pending for the two that remain.
    expect(probe.err().match(/The scope is pending/g)).toHaveLength(2);
  });

  it('says the fingerprint of the key it takes from its store while it waits', async () => {
    const rotated = await resolveSigningKey({ keyEnv: 'UNUSED', seed: ROTATED_SEED });
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' && request.headers['x-cloudmap-agent'] === key.agentId && earlier.some((entry) => entry.route === 'hello')
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : settledAfter(9, 'active')(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    await runAgent({ ...options(discovery, 3), reloadKey: () => Promise.resolve(rotated) }, deps);

    const said = probe.out().match(/Fingerprint: \S+/g);
    expect(said).toEqual([`Fingerprint: ${key.agentId.toUpperCase()}`, `Fingerprint: ${rotated.agentId.toUpperCase()}`]);
  });

  it('pushes the whole estate to a source deleted and approved again, even one that did not change', async () => {
    // Pushed once, then deleted: the heartbeat is refused, the new hello is left
    // pending, and the one after it finds the scope approved.
    const deleted = (earlier: readonly RecordedRequest[]): boolean => earlier.some((entry) => entry.route === 'heartbeat');
    ingest = await startFakeIngest((request, earlier) => {
      if (request.route === 'heartbeat' && !deleted(earlier)) return { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } };
      return request.route === 'hello' && deleted(earlier) && earlier.filter((entry) => entry.route === 'hello').length === 1
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: false, config: { ...CONFIG, scopeStatus: 'pending' } } }
        : ok(request, earlier);
    });
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary).toMatchObject({ pushes: 2, heartbeats: 0, exitCode: 0 });
    expect(probe.delays[1]).toBe(PENDING_DELAY_MS);
    expect(ingest.requests.at(-1)?.route).toBe('snapshots');
  });

  /** What a server remembers of a scope: nothing before its hello, nor once it was rejected. */
  interface Remembered {
    scope: 'pending' | 'active' | undefined;
  }

  /** A server that knows the scope from its `hello` on, and calls `pending` one it does not know, as Mihari does. */
  const remembering =
    (memory: Remembered): IngestResponder =>
    (request, earlier) => {
      if (request.route === 'hello') memory.scope ??= 'pending';
      const config = { ...CONFIG, scopeStatus: memory.scope ?? 'pending' };
      if (request.route === 'config') return { status: 200, body: { sourceId: SOURCE_ID, config } };
      return memory.scope === 'active' ? ok(request, earlier) : { status: 202, body: { sourceId: SOURCE_ID, accepted: false, config } };
    };

  /** `deps` whose n-th wait is when somebody takes the n-th decision; `seen` is what they had in front of them. */
  const deciding = (deps: AgentDeps, memory: Remembered, decisions: readonly Remembered['scope'][]) => {
    const seen: Remembered['scope'][] = [];
    const sleep = async (ms: number): Promise<void> => {
      seen.push(memory.scope);
      memory.scope = decisions[seen.length - 1];
      await deps.sleep(ms);
    };
    return { deps: { ...deps, sleep }, seen };
  };

  it('comes back for approval when its source is rejected while it runs', async () => {
    const memory: Remembered = { scope: undefined };
    ingest = await startFakeIngest(remembering(memory));
    const { deps, discovery, probe } = harness();
    const people = deciding(deps, memory, [undefined, 'active']);

    const summary = await runAgent(options(discovery, 3), people.deps);

    expect(people.seen).toEqual(['pending', 'pending']);
    expect(probe.delays).toEqual([PENDING_DELAY_MS, PENDING_DELAY_MS]);
    expect(summary).toMatchObject({ pushes: 1, exitCode: 0 });
  });

  it('waits for approval again when a push finds its scope pending', async () => {
    // Disabled, then enabled, between a hello and the push: the scope is known, and its key is to be approved again.
    const memory: Remembered = { scope: 'active' };
    const respond = remembering(memory);
    ingest = await startFakeIngest((request, earlier) => {
      if (request.route === 'snapshots' && !earlier.some((entry) => entry.route === 'snapshots')) memory.scope = 'pending';
      return respond(request, earlier);
    });
    const { deps, discovery, probe } = harness();
    const people = deciding(deps, memory, ['pending', 'active']);

    const summary = await runAgent(options(discovery, 3), people.deps);

    expect(summary).toMatchObject({ pushes: 1, exitCode: 0 });
    expect(probe.delays).toEqual([PENDING_DELAY_MS, PENDING_DELAY_MS]);
    expect(probe.discoveries()).toBe(2);
    expect(probe.out()).toMatch(/Fingerprint: /);
    expect(probe.err()).not.toContain('did not accept seq');
    expect(ingest.on('snapshots')).toHaveLength(2);
  });

  it('waits for approval again when a heartbeat finds its scope pending, then pushes the estate that did not change', async () => {
    const memory: Remembered = { scope: 'active' };
    ingest = await startFakeIngest(remembering(memory));
    const { deps, discovery, probe } = harness();
    const people = deciding(deps, memory, ['pending', 'active']);

    const summary = await runAgent(options(discovery, 3), people.deps);

    expect(ingest.requests.map((request) => request.route)).toEqual(['config', 'hello', 'snapshots', 'heartbeat', 'hello', 'snapshots']);
    // The server took no heartbeat: the one it was sent found the scope pending.
    expect(summary).toMatchObject({ pushes: 2, heartbeats: 0, exitCode: 0 });
    expect(probe.delays).toEqual([CONFIG.fullIntervalMin * 60_000, PENDING_DELAY_MS]);
    expect(probe.out().match(/Fingerprint: /g)).toHaveLength(1);
  });

  it('waits for approval again when the push sent once more after a hello finds its scope pending', async () => {
    const memory: Remembered = { scope: 'active' };
    const respond = remembering(memory);
    ingest = await startFakeIngest((request, earlier) => {
      const pushes = earlier.filter((entry) => entry.route === 'snapshots').length;
      if (request.route !== 'snapshots' || pushes > 1) return respond(request, earlier);
      if (pushes === 0) return { status: 403, body: { error: { code: 'HELLO_REQUIRED', message: 'unknown pair' } } };
      memory.scope = 'pending';
      return respond(request, earlier);
    });
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deciding(deps, memory, ['pending', 'active']).deps);

    expect(probe.delays).toEqual([PENDING_DELAY_MS, PENDING_DELAY_MS]);
    // One for the push that found it pending, one once it is approved: none while it waits.
    expect(probe.discoveries()).toBe(2);
    expect(summary).toMatchObject({ pushes: 1, exitCode: 0 });
  });

  it('says its fingerprint again for a new wait, after an approval', async () => {
    const memory: Remembered = { scope: undefined };
    ingest = await startFakeIngest(remembering(memory));
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 3), deciding(deps, memory, ['active', 'pending']).deps);

    expect(ingest.on('snapshots')).toHaveLength(1);
    expect(probe.out().match(/Fingerprint: /g)).toHaveLength(2);
  });

  it('ends as a success when its last push finds the scope pending: it is held for approval, not refused', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'snapshots' ? { status: 202, body: { sourceId: SOURCE_ID, accepted: false, config: { ...CONFIG, scopeStatus: 'pending' } } } : ok(request, earlier),
    );
    const { deps, discovery } = harness();

    expect(await runAgent(options(discovery, 1), deps)).toMatchObject({ pushes: 0, exitCode: 0 });
  });

  describe.each([
    [429, 'RATE_LIMITED', 5],
    [503, 'UNAVAILABLE', 1],
    [522, 'CONNECTION_TIMED_OUT', 1],
  ] as const)('when its very first question is answered %i', (status, code, exitCode) => {
    const refusal = { status, body: { error: { code, message: 'later' } } };

    it('comes back later and pushes, without discovering again for the question', async () => {
      ingest = await startFakeIngest((request, earlier) => (request.route === 'config' && earlier.length === 0 ? refusal : ok(request, earlier)));
      const { deps, discovery, probe } = harness();

      expect(await runAgent(options(discovery, 3), deps)).toMatchObject({ pushes: 1, exitCode: 0 });
      expect(probe.delays[0]).toBe(DEFAULT_BASE_DELAY_MS);
      expect(probe.err()).toContain(`config answered ${String(status)}`);
      expect(ingest.requests.slice(0, 4).map((request) => request.route)).toEqual(['config', 'config', 'hello', 'snapshots']);
    });

    it('discovers once however long it is put off, and does not end as a success', async () => {
      ingest = await startFakeIngest((request, earlier) => (request.route === 'config' ? refusal : ok(request, earlier)));
      const { deps, discovery, probe } = harness();

      expect(await runAgent(options(discovery, 3), deps)).toMatchObject({ cycles: 3, pushes: 0, exitCode });
      expect(probe.discoveries()).toBe(1);
      expect(probe.delays).toEqual([DEFAULT_BASE_DELAY_MS, 2 * DEFAULT_BASE_DELAY_MS]);
    });
  });

  it('stops without discovering when the scope is disabled while it waits', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' && earlier.some((entry) => entry.route === 'hello')
        ? { status: 403, body: { error: { code: 'SCOPE_DISABLED', message: 'an owner or admin must enable it' } } }
        : settledAfter(1, 'active')(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 5), deps);

    expect(summary).toMatchObject({ cycles: 2, pushes: 0, exitCode: 5 });
    expect(probe.err()).toContain('scope disabled: hello answered 403 SCOPE_DISABLED: an owner or admin must enable it');
    expect(probe.discoveries()).toBe(1);
    expect(ingest.on('snapshots')).toHaveLength(0);
  });

  it('waits with its key when the scope was approved for another one', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' && earlier.some((entry) => entry.route === 'hello')
        ? { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } }
        : settledAfter(1, 'active')(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(summary).toMatchObject({ cycles: 3, pushes: 0, exitCode: 5 });
    expect(probe.delays).toEqual([PENDING_DELAY_MS, KEY_REFUSED_DELAY_MS]);
    expect(probe.err()).toMatch(/Arm next key/);
    expect(ingest.on('snapshots')).toHaveLength(0);
  });
});
