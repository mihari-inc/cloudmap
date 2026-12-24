// SPDX-License-Identifier: MIT

/**
 * The loop when the server does not take what it sends: how soon it sends it
 * again, and what it reads again for it. Against a real ingest endpoint on
 * 127.0.0.1 and a fake clock, like `loop.test.ts`.
 */
import { readFile } from 'node:fs/promises';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Snapshot } from '@mihari/cloudmap';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveSigningKey } from '../push/credentials.js';
import type { SigningIdentity } from '../push/credentials.js';
import { fixture, startFakeIngest } from '../testing.js';
import type { FakeIngest, IngestResponder, RecordedRequest } from '../testing.js';
import { DEFAULT_BASE_DELAY_MS, MAX_DELAY_MS } from './backoff.js';
import type { Discovery } from './discovery.js';
import { agentOptions, CONFIG, loopHarness, ok, SEED, SOURCE_ID } from './loop-testing.js';
import { runAgent } from './loop.js';
import type { AgentDeps } from './loop.js';

/** The wait after a message the server took. */
const INTERVAL_MS = CONFIG.fullIntervalMin * 60_000;
/** The first waits of a back-off, without jitter. */
const step = (...factors: readonly number[]): number[] => factors.map((factor) => factor * DEFAULT_BASE_DELAY_MS);

let ingest: FakeIngest | undefined;
let key: SigningIdentity;
let base: Snapshot;

beforeEach(async () => {
  key = await resolveSigningKey({ keyEnv: 'UNUSED', seed: SEED });
  base = validateSnapshot(JSON.parse(await readFile(fixture('snapshots/aws-small.json'), 'utf8')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ingest?.close();
  ingest = undefined;
});

const harness = () => loopHarness(base);
const options = (discovery: Discovery, maxCycles: number) => agentOptions(ingest?.url ?? '', key, discovery, maxCycles);

type Answer = ReturnType<IngestResponder>;
const refusal = (status: number, code: string): Answer => ({ status, body: { error: { code, message: 'later' } } });
const sentOn = (route: string, earlier: readonly RecordedRequest[]): number => earlier.filter((entry) => entry.route === route).length;

/** A server that answers `answer` to the first `times` messages of `route`, and takes the others. */
const refusing =
  (route: string, answer: Answer, times = Number.POSITIVE_INFINITY): IngestResponder =>
  (request, earlier) =>
    request.route === route && sentOn(route, earlier) < times ? answer : ok(request, earlier);

/** A server that takes everything and asks for a push every 5 minutes. */
const every5Minutes: IngestResponder = (request) => ({
  status: request.route === 'snapshots' ? 202 : 200,
  body: { sourceId: SOURCE_ID, accepted: true, config: { ...CONFIG, fullIntervalMin: 5 } },
});
/** The back-off that never exceeds those 5 minutes. */
const UP_TO_5_MINUTES = step(1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300);

/** `deps` on a clock that only a wait moves; the one of the harness moves each time it is read. */
const clocked = (deps: AgentDeps): AgentDeps => {
  let now = 1_700_000_000_000;
  return {
    ...deps,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      await deps.sleep(ms);
    },
  };
};

describe('runAgent, when the server does not take its message', () => {
  it.each([
    [402, 'QUOTA'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [522, 'CONNECTION_TIMED_OUT'],
  ] as const)('sends a snapshot answered %i again after a back-off, not an interval later, and discovers once', async (status, code) => {
    ingest = await startFakeIngest(refusing('snapshots', refusal(status, code), 3));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 5), deps);

    // Three refusals, the push, then the heartbeat an interval later.
    expect(probe.delays).toEqual([...step(1, 2, 4), INTERVAL_MS]);
    expect(summary).toMatchObject({ pushes: 1, heartbeats: 1, exitCode: 0 });
    expect(probe.discoveries()).toBe(2);
    expect(probe.err()).toContain(`snapshot answered ${String(status)} ${code}: later`);
  });

  it('sends a refused heartbeat again after a back-off, without discovering', async () => {
    ingest = await startFakeIngest(refusing('heartbeat', refusal(503, 'UNAVAILABLE'), 2));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 4), deps);

    expect(probe.delays).toEqual([INTERVAL_MS, ...step(1, 2)]);
    expect(summary).toMatchObject({ pushes: 1, heartbeats: 1, exitCode: 0 });
    // One for the push, one for the heartbeat.
    expect(probe.discoveries()).toBe(2);
  });

  it('sends the estate again with a higher seq at once when the server already passed the one it used', async () => {
    const AHEAD = 4_000_000_000;
    ingest = await startFakeIngest(refusing('snapshots', { status: 202, body: { sourceId: SOURCE_ID, accepted: false, lastSeq: AHEAD, config: CONFIG } }, 1));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 2), deps);

    expect(summary).toMatchObject({ pushes: 1, exitCode: 0 });
    expect(probe.delays).toEqual(step(1));
    expect(probe.discoveries()).toBe(1);
  });

  it('never sends two attempts under one seq, even within one second', async () => {
    ingest = await startFakeIngest(refusing('snapshots', refusal(503, 'UNAVAILABLE'), 2));
    const { deps, discovery } = harness();

    await runAgent(options(discovery, 3), { ...deps, now: () => 1_700_000_000_000 });

    const seqs = ingest.on('snapshots').map((request) => Number(request.headers['x-cloudmap-seq']));
    expect(seqs).toEqual([1_700_000_000, 1_700_000_001, 1_700_000_002]);
  });

  it('discovers again once its estate is an interval old, and comes back no later than it would have', async () => {
    ingest = await startFakeIngest((request, earlier) => (request.route === 'snapshots' ? refusal(503, 'UNAVAILABLE') : every5Minutes(request, earlier)));
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 13), clocked(deps));

    expect(probe.delays).toEqual(UP_TO_5_MINUTES);
    // The first estate is read again 511 s after it was, then at each interval.
    expect(probe.discoveries()).toBe(5);
  });

  it('waits 15 minutes at most, however long the interval is', async () => {
    ingest = await startFakeIngest(refusing('snapshots', refusal(503, 'UNAVAILABLE')));
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 13), deps);

    expect(probe.delays.slice(-2)).toEqual([MAX_DELAY_MS, MAX_DELAY_MS]);
  });

  it.each([
    [429, 'PENDING_SCOPE_LIMIT'],
    [503, 'UNAVAILABLE'],
  ] as const)('spaces its hellos up to 15 minutes when they are answered %i, whatever the interval: servers count them by the hour', async (status, code) => {
    ingest = await startFakeIngest((request, earlier) => (request.route === 'hello' ? refusal(status, code) : every5Minutes(request, earlier)));
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 13), deps);

    expect(probe.delays.slice(-2)).toEqual([MAX_DELAY_MS, MAX_DELAY_MS]);
  });

  it('keeps the interval for a server that asks for the hello it just took: each attempt sends the estate twice', async () => {
    ingest = await startFakeIngest(refusing('snapshots', refusal(403, 'HELLO_REQUIRED')));
    const { deps, discovery, probe } = harness();

    expect(await runAgent(options(discovery, 3), deps)).toMatchObject({ pushes: 0, exitCode: 5 });
    expect(probe.delays).toEqual([INTERVAL_MS, INTERVAL_MS]);
  });

  it('keeps the interval when the daily byte budget is spent, and says why', async () => {
    ingest = await startFakeIngest(refusing('snapshots', refusal(429, 'BYTE_BUDGET')));
    const { deps, discovery, probe } = harness();

    const summary = await runAgent(options(discovery, 3), deps);

    expect(probe.delays).toEqual([INTERVAL_MS, INTERVAL_MS]);
    expect(summary).toMatchObject({ pushes: 0, exitCode: 5 });
    expect(probe.err()).toContain('snapshot answered 429 BYTE_BUDGET: later');
    expect(probe.err()).not.toMatch(/retry \d+ after/);
  });

  it('keeps the interval for a heartbeat too when the daily byte budget is spent', async () => {
    ingest = await startFakeIngest(refusing('heartbeat', refusal(429, 'BYTE_BUDGET')));
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 3), deps);

    expect(probe.delays).toEqual([INTERVAL_MS, INTERVAL_MS]);
  });

  it('starts its back-off over after a message the server took', async () => {
    const down = refusal(503, 'UNAVAILABLE');
    ingest = await startFakeIngest((request, earlier) =>
      (request.route === 'snapshots' && sentOn('snapshots', earlier) < 2) || (request.route === 'heartbeat' && sentOn('heartbeat', earlier) < 1) ? down : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 6), deps);

    // Two refusals and a push, then one refusal and a heartbeat.
    expect(probe.delays).toEqual([...step(1, 2), INTERVAL_MS, ...step(1), INTERVAL_MS]);
  });

  it('starts its back-off over for the push once the hello that was put off is taken', async () => {
    ingest = await startFakeIngest((request, earlier) =>
      (request.route === 'hello' && sentOn('hello', earlier) < 2) || request.route === 'snapshots' ? refusal(503, 'UNAVAILABLE') : ok(request, earlier),
    );
    const { deps, discovery, probe } = harness();

    await runAgent(options(discovery, 5), deps);

    expect(probe.delays).toEqual(step(1, 2, 1, 2));
    expect(probe.discoveries()).toBe(1);
  });

  it('pushes the estate it holds when the server that put its first question off takes it', async () => {
    ingest = await startFakeIngest(refusing('config', refusal(503, 'UNAVAILABLE'), 2));
    const { deps, discovery, probe } = harness();

    expect(await runAgent(options(discovery, 3), deps)).toMatchObject({ pushes: 1, exitCode: 0 });
    expect(probe.discoveries()).toBe(1);
  });

  it('says hello for the estate it holds when the server forgot the agent in between', async () => {
    const answers = [refusal(503, 'UNAVAILABLE'), refusal(403, 'HELLO_REQUIRED')] as const;
    ingest = await startFakeIngest((request, earlier) => (request.route === 'snapshots' ? answers[sentOn('snapshots', earlier)] : undefined) ?? ok(request, earlier));
    const { deps, discovery, probe } = harness();

    expect(await runAgent(options(discovery, 2), deps)).toMatchObject({ pushes: 1, exitCode: 0 });
    expect(ingest.requests.map((request) => request.route)).toEqual(['config', 'hello', 'snapshots', 'snapshots', 'hello', 'snapshots']);
    expect(probe.discoveries()).toBe(1);
  });

  describe('when the connection itself fails', () => {
    /** Makes the server unreachable for the first `times` requests on `route`. */
    const unreachable = (route: string, times: number): void => {
      const real = globalThis.fetch;
      let failed = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (!path.endsWith(`/${route}`) || failed >= times) return await real(input, init);
        failed += 1;
        throw new TypeError('fetch failed');
      });
    };

    it.each(['config', 'hello', 'snapshots'] as const)('sends %s again after a back-off, without discovering again', async (route) => {
      ingest = await startFakeIngest(ok);
      const { deps, discovery, probe } = harness();
      unreachable(route, 3);

      expect(await runAgent(options(discovery, 4), deps)).toMatchObject({ pushes: 1, exitCode: 0 });
      expect(probe.delays).toEqual(step(1, 2, 4));
      expect(probe.discoveries()).toBe(1);
    });

    it('sends a heartbeat again after a back-off, without discovering again', async () => {
      ingest = await startFakeIngest(ok);
      const { deps, discovery, probe } = harness();
      unreachable('heartbeat', 2);

      expect(await runAgent(options(discovery, 4), deps)).toMatchObject({ pushes: 1, heartbeats: 1, exitCode: 0 });
      expect(probe.delays).toEqual([INTERVAL_MS, ...step(1, 2)]);
      expect(probe.discoveries()).toBe(2);
    });

    it('discovers again before it pushes when its first hello was lost for longer than the interval', async () => {
      ingest = await startFakeIngest(every5Minutes);
      const { deps, discovery, probe } = harness();
      unreachable('hello', 12);

      expect(await runAgent(options(discovery, 13), clocked(deps))).toMatchObject({ pushes: 1, exitCode: 0 });
      // One to say hello, one for what is pushed: none while the server cannot be reached.
      expect(probe.discoveries()).toBe(2);
    });

    it('remembers what its hello taught it: the interval, and that it need not be said again', async () => {
      ingest = await startFakeIngest(every5Minutes);
      const { deps, discovery, probe } = harness();
      unreachable('snapshots', 12);

      expect(await runAgent(options(discovery, 13), clocked(deps))).toMatchObject({ pushes: 1, exitCode: 0 });
      expect(probe.delays).toEqual(UP_TO_5_MINUTES);
      expect(probe.discoveries()).toBe(5);
      expect(ingest.requests.map((request) => request.route)).toEqual(['config', 'hello', 'snapshots']);
    });
  });
});
