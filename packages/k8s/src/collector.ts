// SPDX-License-Identifier: MIT

/**
 * The informer-driven collector.
 *
 * It watches the seventeen kinds of `resources.ts` through a {@link KubeSource}
 * — the port an adapter over a Kubernetes client implements — and keeps the
 * pruned result in a coalescing store. A full snapshot is available at any
 * time; the agent takes one at boot, after every reconnect and every
 * `fullIntervalMin`, and pushes a delta in between when the store reports a
 * change.
 *
 * The port exists so that everything above it is testable against hand-written
 * API objects, and so that the client library stays confined to one adapter
 * file. Nothing here opens a socket, reads a kubeconfig or knows a URL.
 *
 * Failures are never thrown: a watch that is refused or times out becomes a
 * `Coverage` row on the next snapshot and the rest of the cluster is still
 * reported, which is what "a run with any denied row is partial, never failed"
 * means for a long-running collector.
 */
import type { Coverage, ScopeRef, Snapshot } from '@mihari/cloudmap';

import type { KubeObject, WatchEvent } from './api-types.js';
import { kubeType } from './api-types.js';
import { clusterIdentity, clusterScopeRef } from './identity.js';
import type { ClusterIdentity } from './identity.js';
import { WATCHED_RESOURCES, apiVersionOf } from './resources.js';
import type { WatchedResource } from './resources.js';
import { createObjectStore } from './store.js';
import type { StoreStats, TypeOverflow } from './store.js';
import { buildSnapshot, typeInfo } from './snapshot.js';

/** What an adapter returns for one open informer. */
export interface WatchHandle {
  /** Stops the informer; never throws. */
  stop(): void;
}

/** The port an adapter over a Kubernetes client implements. */
export interface KubeSource {
  /**
   * Opens one informer.
   *
   * @param resource - the resource to watch.
   * @param onEvent - called for every add, update and delete, and on every resync.
   * @param onError - called when the watch is refused, times out or drops; the collector keeps running.
   * @returns a handle that stops the informer; resolves once the initial list has been delivered.
   */
  watch(
    resource: WatchedResource,
    onEvent: (event: WatchEvent) => void,
    onError: (error: unknown) => void,
  ): Promise<WatchHandle>;
}

/** Options of {@link createCollector}. */
export interface CollectorOptions {
  readonly source: KubeSource;
  /** Display name of the cluster; identity is always the `kube-system` UID. */
  readonly name?: string;
  /** Defaults to {@link WATCHED_RESOURCES}; a smaller set is a narrower collector, never a wider one. */
  readonly resources?: readonly WatchedResource[];
  /** Clock, injected so a snapshot is reproducible in a test. */
  readonly observedAt?: () => string;
  /**
   * Objects one `apiVersion/kind` may contribute before the store stops growing
   * and reports `truncated`. Defaults to the store's own ceiling, which is far
   * above any real cluster.
   */
  readonly maxPerType?: number | undefined;
}

/** What {@link Collector.describeScope} answers. */
export interface ScopeDescription {
  readonly scope: ScopeRef;
  /** Object count per `apiVersion/kind`. */
  readonly counts: Readonly<Record<string, number>>;
}

/** A running collector. */
export interface Collector {
  /** Opens every informer and waits for the initial lists. */
  start(): Promise<void>;
  /** Stops every informer; safe to call twice. */
  stop(): Promise<void>;
  /**
   * A full snapshot of everything currently held; clears the change set.
   *
   * @throws CloudmapError `E_K8S_CLUSTER_IDENTITY` when the `kube-system`
   * namespace has not been seen — without it there is no scope to push to.
   */
  snapshot(): Promise<Snapshot>;
  /** The scope and the object counts, without normalising anything. */
  describeScope(): Promise<ScopeDescription>;
  /** The pruned objects currently held. */
  objects(): readonly KubeObject[];
  stats(): StoreStats;
}

const FORBIDDEN = /forbidden|unauthorized|cannot list|401|403/i;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * A failed watch as a coverage row. The service name is the registry's, the
 * same vocabulary `Resource.service` uses, so an `ok` row and a `denied` row
 * for the same API group never coexist under two spellings.
 */
const coverageOf = (resource: WatchedResource, error: unknown): Coverage => ({
  provider: 'kubernetes',
  service: typeInfo(`${apiVersionOf(resource)}/${resource.kind}`).service,
  status: FORBIDDEN.test(messageOf(error)) ? 'denied' : 'timeout',
  error: messageOf(error),
});

/** A kind that hit the store's ceiling, as a coverage row rather than an unbounded map. */
const overflowCoverage = (overflow: TypeOverflow): Coverage => ({
  provider: 'kubernetes',
  service: typeInfo(overflow.type).service,
  status: 'truncated',
  rows: overflow.kept,
  error: `${overflow.type}: the collector holds ${String(overflow.kept)} object(s) of this kind and refused ${String(overflow.dropped)} more`,
});

/**
 * Creates a collector over a source.
 *
 * @param options - the source, the cluster display name and the watched set.
 * @returns the collector; nothing is watched until `start()` is called.
 */
export const createCollector = (options: CollectorOptions): Collector => {
  const store = createObjectStore(options.maxPerType === undefined ? {} : { maxPerType: options.maxPerType });
  const watched = options.resources ?? WATCHED_RESOURCES;
  const handles: WatchHandle[] = [];
  const failures = new Map<string, Coverage>();
  const clock = options.observedAt ?? ((): string => new Date().toISOString());
  let cluster: ClusterIdentity | undefined;

  const identity = (): ClusterIdentity => {
    const resolved = cluster ?? clusterIdentity(store.all(), options.name === undefined ? {} : { name: options.name });
    cluster = resolved;
    return resolved;
  };

  return {
    start: async (): Promise<void> => {
      const opened = await Promise.all(
        watched.map(async (resource) =>
          options.source.watch(
            resource,
            (event) => {
              store.apply(event);
            },
            (error) => {
              failures.set(resource.plural, coverageOf(resource, error));
            },
          ),
        ),
      );
      handles.push(...opened);
    },
    stop: async (): Promise<void> => {
      for (const handle of handles.splice(0)) handle.stop();
    },
    snapshot: async (): Promise<Snapshot> => {
      const objects = store.all();
      const snapshot = await buildSnapshot(objects, {
        cluster: identity(),
        observedAt: clock(),
        coverage: [...failures.values(), ...store.overflows().map(overflowCoverage)],
      });
      store.drain();
      return snapshot;
    },
    describeScope: async (): Promise<ScopeDescription> => {
      const counts = store.all().reduce<Record<string, number>>((acc, object) => {
        const type = kubeType(object) ?? 'unknown';
        return { ...acc, [type]: (acc[type] ?? 0) + 1 };
      }, {});
      return { scope: clusterScopeRef(identity()), counts };
    },
    objects: (): readonly KubeObject[] => store.all(),
    stats: (): StoreStats => store.stats(),
  };
};
