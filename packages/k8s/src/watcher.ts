// SPDX-License-Identifier: MIT

/**
 * One kind, watched forever.
 *
 * A watcher is the list-then-watch loop of an informer, written against the
 * narrow {@link KubeClient} of `client.ts` so every branch of it is reachable
 * from a hand-written client: the initial paginated list, the watch opened at
 * that list's `resourceVersion`, the resync when the version ages out, and the
 * backed-off reconnect when the stream closes.
 *
 * Three properties are worth stating, because getting any of them wrong shows
 * up only against a real API server:
 *
 * 1. **Nothing throws out of the loop.** A refused list is reported once
 *    through `onError` — RBAC does not fix itself on a timer — and every other
 *    failure is retried with a jittered exponential back-off. The collector
 *    turns those reports into `Coverage` rows, which is what "a run with any
 *    denied row is partial, never failed" means for a long-running collector.
 * 2. **An expired `resourceVersion` is not a failure.** The API server sends a
 *    410 `Status` when the version a watch resumes from has aged out of etcd's
 *    window; the answer is a fresh list, immediately and without back-off, not
 *    a reported error and not an unhandled rejection.
 * 3. **A resync deletes what vanished.** Between two lists an object may be
 *    gone with no `DELETED` frame ever seen, so the watcher remembers the uids
 *    it delivered and emits a tombstone for those the new list no longer
 *    carries. Without it the store would keep ghosts until the process
 *    restarted.
 *
 * Objects are pruned here, in the callback, before they reach the store: the
 * adapter is the boundary the API server's bytes stop at.
 */
import { setTimeout as pauseFor } from 'node:timers/promises';

import type { KubeObject, WatchEvent, WatchEventType } from './api-types.js';
import { uidOf } from './api-types.js';
import type { KubeClient, WatchStream } from './client.js';
import { LIST_PAGE_LIMIT, isForbidden } from './client.js';
import type { WatchHandle } from './collector.js';
import { stringAt } from './json.js';
import { pruneObject } from './prune.js';
import { apiVersionOf } from './resources.js';
import type { WatchedResource } from './resources.js';
import { listAll, openWatch } from './watch-stream.js';
import type { StreamSink, WatchOutcome } from './watch-stream.js';

/** First back-off step after a closed or failed watch. */
export const WATCH_BASE_DELAY_MS = 1_000;
/** Ceiling of the reconnect back-off. */
export const WATCH_MAX_DELAY_MS = 30_000;
/** Fraction of the delay the jitter may add or remove. */
export const WATCH_JITTER_RATIO = 0.2;

/** Knobs of {@link watchBackoffDelay}; `random` is injected so a test asserts an exact schedule. */
export interface WatchBackoffOptions {
  readonly baseMs?: number | undefined;
  readonly maxMs?: number | undefined;
  readonly random?: (() => number) | undefined;
}

/**
 * Jittered exponential back-off between two reconnects.
 *
 * @param attempt - consecutive failures so far; 1 is the first retry.
 * @param options - base step, ceiling and the random source.
 * @returns the delay in milliseconds, ±{@link WATCH_JITTER_RATIO} around the step.
 */
export const watchBackoffDelay = (attempt: number, options: WatchBackoffOptions = {}): number => {
  const base = options.baseMs ?? WATCH_BASE_DELAY_MS;
  const max = options.maxMs ?? WATCH_MAX_DELAY_MS;
  const random = options.random ?? Math.random;
  const steps = Math.max(0, Math.trunc(attempt) - 1);
  const raw = Math.min(base * 2 ** steps, max);
  return Math.round(raw * (1 + WATCH_JITTER_RATIO * (2 * random() - 1)));
};

/** What {@link runWatchLoop} drives; everything in it is injected by {@link createWatcher}. */
export interface WatchLoop {
  /** Lists the kind in full and records where to watch from. */
  readonly sync: () => Promise<void>;
  /** Opens one watch and resolves when it ends. */
  readonly watch: () => Promise<WatchOutcome>;
  readonly pause: (ms: number) => Promise<void>;
  readonly backoff: (attempt: number) => number;
  readonly onError: (error: unknown) => void;
  /** Called once the initial list has been delivered — or refused. */
  readonly ready: () => void;
  readonly stopped: () => boolean;
}

/**
 * The loop itself: list, watch, and decide what a failure means.
 *
 * @param loop - the injected steps.
 * @returns when the watcher has been stopped, or when the kind is refused.
 */
export const runWatchLoop = async (loop: WatchLoop): Promise<void> => {
  let attempt = 0;
  let synced = false;
  while (!loop.stopped()) {
    try {
      if (!synced) {
        await loop.sync();
        synced = true;
        attempt = 0;
        loop.ready();
      }
      const outcome = await loop.watch();
      if (loop.stopped()) break;
      // An expired resourceVersion is a resync, at once and without back-off.
      if (outcome.kind === 'expired') synced = false;
      else {
        if (outcome.error !== undefined) {
          attempt += 1;
          loop.onError(outcome.error);
        }
        await loop.pause(loop.backoff(Math.max(1, attempt)));
      }
    } catch (error) {
      loop.ready();
      if (loop.stopped()) break;
      attempt += 1;
      loop.onError(error);
      // A refusal is permanent: the answer is the coverage row, not a retry.
      if (isForbidden(error)) break;
      await loop.pause(loop.backoff(attempt));
    }
  }
  loop.ready();
};

/** Options of {@link createWatcher}. */
export interface WatcherOptions {
  readonly client: KubeClient;
  readonly resource: WatchedResource;
  /** Called for every add, update and delete, with a pruned object. */
  readonly onEvent: (event: WatchEvent) => void;
  /** Called when a list or a watch fails; never for an expiry or a clean close. */
  readonly onError: (error: unknown) => void;
  /** Objects per list page; defaults to {@link LIST_PAGE_LIMIT}. */
  readonly pageLimit?: number | undefined;
  /** How the loop waits, injected so a test runs without a clock. */
  readonly delay?: ((ms: number) => Promise<void>) | undefined;
  /** Jitter source, injected so a test asserts an exact schedule. */
  readonly random?: (() => number) | undefined;
}

/** A running watcher: a {@link WatchHandle} plus its initial list. */
export interface Watcher extends WatchHandle {
  /** Opens the loop; resolves once the initial list has been delivered — or refused. */
  start(): Promise<void>;
}

/** A one-shot gate: `wait` resolves the first time `open` is called. */
const latch = (): { readonly wait: Promise<void>; readonly open: () => void } => {
  let signal: (() => void) | undefined;
  const wait = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return {
    wait,
    open: (): void => {
      signal?.();
      signal = undefined;
    },
  };
};

const defaultPause = async (ms: number): Promise<void> => {
  await pauseFor(ms, undefined, { ref: false });
};

/**
 * Creates the list-and-watch loop for one kind.
 *
 * @param options - the client, the resource and the two callbacks.
 * @returns the watcher; nothing is listed until `start()` is called.
 */
export const createWatcher = (options: WatcherOptions): Watcher => {
  const { client, onError, onEvent, resource } = options;
  const known = new Set<string>();
  const state = { stopped: false, version: '', stream: undefined as WatchStream | undefined, loop: undefined as Promise<void> | undefined };
  const first = latch();

  const deliver = (type: WatchEventType, object: KubeObject): void => {
    state.version = stringAt(object, 'metadata.resourceVersion') ?? state.version;
    const uid = uidOf(object);
    if (uid !== undefined) {
      if (type === 'DELETED') known.delete(uid);
      else known.add(uid);
    }
    onEvent({ type, object: pruneObject(object) });
  };

  /** A tombstone for an object that vanished while the watch was blind. */
  const forget = (uid: string): void => {
    known.delete(uid);
    onEvent({ type: 'DELETED', object: { apiVersion: apiVersionOf(resource), kind: resource.kind, metadata: { uid } } });
  };

  const sink: StreamSink = {
    deliver,
    bookmark: (object: KubeObject): void => {
      state.version = stringAt(object, 'metadata.resourceVersion') ?? state.version;
    },
    stopped: (): boolean => state.stopped,
    attach: (stream: WatchStream): void => {
      state.stream = stream;
      if (state.stopped) stream.abort();
    },
  };

  const sync = async (): Promise<void> => {
    const result = await listAll(client, resource, options.pageLimit ?? LIST_PAGE_LIMIT, sink);
    for (const uid of [...known]) if (!result.uids.has(uid)) forget(uid);
    state.version = result.resourceVersion;
  };

  const loop = async (): Promise<void> =>
    await runWatchLoop({
      sync,
      watch: async (): Promise<WatchOutcome> => await openWatch(client, resource, state.version, sink),
      pause: options.delay ?? defaultPause,
      backoff: (attempt: number): number => watchBackoffDelay(attempt, { random: options.random }),
      onError,
      ready: first.open,
      stopped: (): boolean => state.stopped,
    });

  return {
    start: async (): Promise<void> => {
      state.loop ??= loop().catch((error: unknown) => {
        first.open();
        onError(error);
      });
      await first.wait;
    },
    stop: (): void => {
      state.stopped = true;
      state.stream?.abort();
      state.stream = undefined;
      first.open();
    },
  };
};
