// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { KubeObject, WatchEvent } from './api-types.js';
import type { CloseHandler, KubeClient, ListOptions, ListPage, PhaseHandler } from './client.js';
import { LIST_PAGE_LIMIT } from './client.js';
import { PLANTED, container, podSpec } from './__fixtures__/planted.js';
import type { WatchedResource } from './resources.js';
import { createObjectStore } from './store.js';
import type { ObjectStore } from './store.js';
import { WATCH_BASE_DELAY_MS, WATCH_MAX_DELAY_MS, createWatcher, watchBackoffDelay } from './watcher.js';

const PODS: WatchedResource = Object.freeze({ group: '', version: 'v1', plural: 'pods', kind: 'Pod', namespaced: true });

/** A pod as the API server returns it: managedFields, planted env values and all. */
const pod = (name: string, uid: string, resourceVersion: string, labels: Readonly<Record<string, string>> = { app: 'web' }): KubeObject => ({
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: {
    name,
    namespace: 'shop',
    uid,
    resourceVersion,
    labels,
    managedFields: [{ manager: 'kubelet', note: PLANTED.managedFields }],
  },
  spec: podSpec('node-a', [container('web', 'registry.example.com/shop/web:1.42.0', 8080)]),
  status: { phase: 'Running', podIP: '10.244.1.9' },
});

/** One watch the fake client opened, with the callbacks the watcher handed it. */
interface Opened {
  readonly from: string;
  readonly phase: PhaseHandler;
  readonly close: CloseHandler;
  aborted: boolean;
}

interface Fake {
  readonly client: KubeClient;
  readonly lists: readonly ListOptions[];
  readonly opened: readonly Opened[];
  /** The watch opened last; throws rather than returning `undefined`. */
  readonly last: () => Opened;
}

/**
 * A client that answers from a script. Past the end of the script the last
 * answer repeats, so a test only writes the responses it cares about.
 */
const createFake = (responses: readonly (ListPage | Error)[]): Fake => {
  const lists: ListOptions[] = [];
  const opened: Opened[] = [];
  const answer = (index: number): ListPage | Error => responses[Math.min(index, responses.length - 1)] ?? { items: [] };
  const client: KubeClient = {
    list: async (_resource: WatchedResource, options: ListOptions): Promise<ListPage> => {
      const response = answer(lists.length);
      lists.push(options);
      if (response instanceof Error) throw response;
      return response;
    },
    watch: async (_resource: WatchedResource, from: string, phase: PhaseHandler, close: CloseHandler) => {
      const stream: Opened = { from, phase, close, aborted: false };
      opened.push(stream);
      return { abort: (): void => { stream.aborted = true; } };
    },
  };
  return {
    client,
    lists,
    opened,
    last: (): Opened => {
      const stream = opened.at(-1);
      if (stream === undefined) throw new Error('the watcher opened no watch');
      return stream;
    },
  };
};

/** Lets the watcher's background loop make progress. */
const tick = async (times = 6): Promise<void> => {
  for (let index = 0; index < times; index += 1) await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
};

interface Harness {
  readonly store: ObjectStore;
  readonly events: readonly WatchEvent[];
  readonly errors: readonly unknown[];
  readonly delays: readonly number[];
}

const harness = (): Harness & { readonly onEvent: (event: WatchEvent) => void; readonly onError: (error: unknown) => void; readonly delay: (ms: number) => Promise<void> } => {
  const store = createObjectStore();
  const events: WatchEvent[] = [];
  const errors: unknown[] = [];
  const delays: number[] = [];
  return {
    store,
    events,
    errors,
    delays,
    onEvent: (event: WatchEvent): void => { events.push(event); store.apply(event); },
    onError: (error: unknown): void => { errors.push(error); },
    delay: async (ms: number): Promise<void> => { delays.push(ms); },
  };
};

describe('createWatcher', () => {
  it('carries an added, a modified and a deleted object into the store', async () => {
    const bench = harness();
    const fake = createFake([{ items: [pod('web-1', 'uid-1', '100')], resourceVersion: '100' }]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay });

    await watcher.start();
    expect(bench.store.all().map((object) => object.metadata?.uid)).toEqual(['uid-1']);
    expect(bench.store.drain()).toEqual(['uid-1']);

    fake.last().phase('MODIFIED', pod('web-1', 'uid-1', '101', { app: 'web', tier: 'edge' }));
    expect(bench.store.drain()).toEqual(['uid-1']);
    expect(bench.store.all()).toHaveLength(1);

    fake.last().phase('DELETED', pod('web-1', 'uid-1', '102'));
    expect(bench.store.all()).toEqual([]);
    expect(bench.events.map((event) => event.type)).toEqual(['ADDED', 'MODIFIED', 'DELETED']);
    watcher.stop();
  });

  it('prunes an object before it reaches the store', async () => {
    // The store prunes too, but an unpruned object must not travel even that
    // far: the adapter is the boundary the API server's bytes stop at.
    const bench = harness();
    const fake = createFake([{ items: [pod('web-1', 'uid-1', '100')], resourceVersion: '100' }]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay });

    await watcher.start();
    const delivered = JSON.stringify(bench.events[0]?.object);
    expect(delivered).not.toContain(PLANTED.managedFields);
    expect(delivered).not.toContain(PLANTED.envValue);
    expect(delivered).not.toContain(PLANTED.volumeSecret);
    expect(bench.events[0]?.object.metadata?.managedFields).toBeUndefined();
    watcher.stop();
  });

  it('pages the initial list with the continue token', async () => {
    const bench = harness();
    const fake = createFake([
      { items: [pod('web-1', 'uid-1', '100')], resourceVersion: '100', continue: 'token-1' },
      { items: [pod('web-2', 'uid-2', '100')], resourceVersion: '100' },
    ]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay });

    await watcher.start();
    expect(fake.lists.map((options) => options.limit)).toEqual([LIST_PAGE_LIMIT, LIST_PAGE_LIMIT]);
    expect(fake.lists[0]?.continue).toBeUndefined();
    expect(fake.lists[1]?.continue).toBe('token-1');
    expect(bench.store.all()).toHaveLength(2);
    watcher.stop();
  });

  it('resyncs on an expired resourceVersion instead of rejecting', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => { rejections.push(reason); };
    process.on('unhandledRejection', onRejection);
    try {
      const bench = harness();
      const fake = createFake([
        { items: [pod('web-1', 'uid-1', '100')], resourceVersion: '100' },
        { items: [pod('web-2', 'uid-2', '200')], resourceVersion: '200' },
      ]);
      const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay });

      await watcher.start();
      expect(fake.opened[0]?.from).toBe('100');

      fake.last().phase('ERROR', { kind: 'Status', reason: 'Expired', code: 410, message: 'too old resource version: 100 (250)' });
      await tick();

      expect(fake.lists).toHaveLength(2);
      expect(fake.opened[1]?.from).toBe('200');
      expect(bench.errors).toEqual([]);
      expect(bench.delays).toEqual([]);
      expect(rejections).toEqual([]);
      // The object that vanished while the watch was blind leaves the store.
      expect(bench.store.all().map((object) => object.metadata?.uid)).toEqual(['uid-2']);
      watcher.stop();
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('reconnects a closed watch after a backoff, resuming rather than re-listing', async () => {
    const bench = harness();
    const fake = createFake([{ items: [], resourceVersion: '100' }]);
    const watcher = createWatcher({
      client: fake.client,
      resource: PODS,
      onEvent: bench.onEvent,
      onError: bench.onError,
      delay: bench.delay,
      random: () => 0.5,
    });

    await watcher.start();
    fake.last().phase('ADDED', pod('web-1', 'uid-1', '140'));
    fake.last().close();
    await tick();

    expect(bench.delays).toEqual([WATCH_BASE_DELAY_MS]);
    expect(fake.lists).toHaveLength(1);
    expect(fake.opened[1]?.from).toBe('140');
    expect(bench.errors).toEqual([]);
    watcher.stop();
  });

  it('backs off exponentially while the list keeps failing', async () => {
    const bench = harness();
    const fake = createFake([new Error('connect ETIMEDOUT 10.0.0.1:443')]);
    const control = { stop: (): void => {} };
    const delays: number[] = [];
    const watcher = createWatcher({
      client: fake.client,
      resource: PODS,
      onEvent: bench.onEvent,
      onError: bench.onError,
      random: () => 0.5,
      delay: async (ms: number): Promise<void> => {
        delays.push(ms);
        if (delays.length >= 3) control.stop();
      },
    });
    control.stop = (): void => { watcher.stop(); };

    await watcher.start();
    await tick();

    expect(delays).toEqual([WATCH_BASE_DELAY_MS, WATCH_BASE_DELAY_MS * 2, WATCH_BASE_DELAY_MS * 4]);
    expect(bench.errors).toHaveLength(3);
  });

  it('reports a refused list once and does not retry it', async () => {
    // RBAC does not fix itself on a timer; the answer is the coverage row the
    // collector builds from this one error, not an endless list loop.
    const bench = harness();
    const fake = createFake([new Error('pods is forbidden: User "system:serviceaccount:mihari:cloudmap" cannot list resource "pods"')]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay });

    await watcher.start();
    await tick();

    expect(bench.errors).toHaveLength(1);
    expect(bench.delays).toEqual([]);
    expect(fake.lists).toHaveLength(1);
    expect(fake.opened).toEqual([]);
    watcher.stop();
  });

  it('resumes from a bookmark, which carries a version and no object', async () => {
    // allowWatchBookmarks lets the API server advance the resourceVersion on a
    // quiet kind; without it a long-idle watch resumes from a version old
    // enough to have expired, and every reconnect costs a full list.
    const bench = harness();
    const fake = createFake([{ items: [], resourceVersion: '100' }]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay, random: () => 0.5 });

    await watcher.start();
    fake.last().phase('BOOKMARK', { apiVersion: 'v1', kind: 'Pod', metadata: { resourceVersion: '900' } });
    fake.last().close();
    await tick();

    expect(bench.events).toEqual([]);
    expect(fake.opened[1]?.from).toBe('900');
    watcher.stop();
  });

  it('reports the Status of a watch that failed for a reason other than expiry', async () => {
    const bench = harness();
    const fake = createFake([{ items: [], resourceVersion: '100' }]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay, random: () => 0.5 });

    await watcher.start();
    fake.last().phase('ERROR', { kind: 'Status', reason: 'InternalError', code: 500, message: 'etcd cluster is unavailable' });
    await tick();

    expect(bench.errors).toHaveLength(1);
    expect(String(bench.errors[0])).toContain('etcd cluster is unavailable');
    expect(bench.delays).toEqual([WATCH_BASE_DELAY_MS]);
    expect(fake.lists).toHaveLength(1);
    watcher.stop();
  });

  it('reports a watch that could not be opened at all', async () => {
    const bench = harness();
    const failing: KubeClient = {
      list: async () => ({ items: [], resourceVersion: '100' }),
      watch: async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.1:443');
      },
    };
    const control = { stop: (): void => {} };
    const delays: number[] = [];
    const watcher = createWatcher({
      client: failing,
      resource: PODS,
      onEvent: bench.onEvent,
      onError: bench.onError,
      random: () => 0.5,
      delay: async (ms: number): Promise<void> => {
        delays.push(ms);
        control.stop();
      },
    });
    control.stop = (): void => { watcher.stop(); };

    await watcher.start();
    await tick();

    expect(bench.errors).toHaveLength(1);
    expect(delays).toEqual([WATCH_BASE_DELAY_MS]);
  });

  it('stops the open watch and opens no other', async () => {
    const bench = harness();
    const fake = createFake([{ items: [], resourceVersion: '100' }]);
    const watcher = createWatcher({ client: fake.client, resource: PODS, onEvent: bench.onEvent, onError: bench.onError, delay: bench.delay });

    await watcher.start();
    watcher.stop();
    fake.last().close();
    await tick();

    expect(fake.last().aborted).toBe(true);
    expect(fake.opened).toHaveLength(1);
    expect(fake.lists).toHaveLength(1);
    watcher.stop();
  });
});

describe('watchBackoffDelay', () => {
  it('doubles each attempt and never exceeds the ceiling', () => {
    const steps = [1, 2, 3, 4, 5, 6, 7, 8, 20].map((attempt) => watchBackoffDelay(attempt, { random: () => 0.5 }));
    expect(steps[0]).toBe(WATCH_BASE_DELAY_MS);
    expect(steps[1]).toBe(WATCH_BASE_DELAY_MS * 2);
    expect(steps.at(-1)).toBe(WATCH_MAX_DELAY_MS);
    expect(Math.max(...steps)).toBeLessThanOrEqual(WATCH_MAX_DELAY_MS);
  });

  it('jitters within a fifth of the delay, so a fleet does not return in lockstep', () => {
    const low = watchBackoffDelay(3, { random: () => 0 });
    const high = watchBackoffDelay(3, { random: () => 1 });
    expect(low).toBe(WATCH_BASE_DELAY_MS * 4 * 0.8);
    expect(high).toBe(WATCH_BASE_DELAY_MS * 4 * 1.2);
  });
});
