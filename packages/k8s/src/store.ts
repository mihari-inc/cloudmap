// SPDX-License-Identifier: MIT

/**
 * The object store an informer set writes into.
 *
 * Two properties matter. First, an object is pruned *inside* the write, so an
 * unpruned object — `managedFields`, env values, secret references — never
 * lives in the store even for the length of one event. Second, writes coalesce:
 * a watch redelivers the same object on every resync and a rollout produces
 * dozens of events for one pod, so the store counts events but marks a change
 * only when the pruned bytes actually differ. That is what turns N events into
 * one push.
 *
 * Third, and for the same reason the AWS side bounds pagination rather than
 * trusting a `NextToken`: the number of objects one kind may contribute is
 * capped. Pruning bounds the size of each object but not how many of them
 * arrive, and the API server is on the far side of a trust boundary this
 * project already treats as hostile elsewhere. Past the ceiling the store stops
 * growing and says `truncated`, which the collector turns into a coverage row —
 * a bounded map that admits it is partial, rather than an unbounded map.
 */
import { canonicalJson } from '@mihari/cloudmap';

import type { KubeObject, WatchEvent } from './api-types.js';
import { kubeType, uidOf } from './api-types.js';
import { pruneObject } from './prune.js';

/**
 * Objects of one `apiVersion/kind` the store will hold. Well past any real
 * cluster (the largest supported node count is 5 000, and pods are the most
 * numerous kind at roughly 110 per node), so reaching it means something is
 * wrong rather than something is big.
 */
export const DEFAULT_MAX_PER_TYPE = 100_000;

/** Counters a caller reads to decide whether a push is worth making. */
export interface StoreStats {
  /** Objects currently held. */
  readonly objects: number;
  /** Events seen since the store was created. */
  readonly events: number;
  /** Objects whose content changed since the last {@link ObjectStore.drain}. */
  readonly changed: number;
  /** Objects refused because their kind was already at the ceiling. */
  readonly dropped: number;
}

/** One kind that hit the ceiling. */
export interface TypeOverflow {
  /** `apiVersion/kind`, as {@link kubeType} spells it. */
  readonly type: string;
  /** Objects held for it — the ceiling. */
  readonly kept: number;
  /** Distinct objects refused since the store was created. */
  readonly dropped: number;
}

/** A coalescing store of pruned objects, keyed by `metadata.uid`. */
export interface ObjectStore {
  /** Applies one watch event; returns `true` when the pruned content changed. */
  apply(event: WatchEvent): boolean;
  /** Every held object, in insertion order. */
  all(): readonly KubeObject[];
  /** The uids changed since the last call, clearing the set. */
  drain(): readonly string[];
  /** The kinds that hit the ceiling, in first-overflow order; empty is the normal case. */
  overflows(): readonly TypeOverflow[];
  stats(): StoreStats;
}

/** Options of {@link createObjectStore}. */
export interface ObjectStoreOptions {
  /** Objects per `apiVersion/kind`; defaults to {@link DEFAULT_MAX_PER_TYPE}. */
  readonly maxPerType?: number | undefined;
}

/**
 * Creates an empty store.
 *
 * @param options - the per-kind ceiling; the default is far above any real cluster.
 * @returns a store; it holds pruned objects only.
 */
export const createObjectStore = (options: ObjectStoreOptions = {}): ObjectStore => {
  const maxPerType = Math.max(1, options.maxPerType ?? DEFAULT_MAX_PER_TYPE);
  const objects = new Map<string, KubeObject>();
  const digests = new Map<string, string>();
  const changed = new Set<string>();
  const held = new Map<string, number>();
  const refused = new Map<string, number>();
  const counters = { events: 0, dropped: 0 };
  const typeOf = (object: KubeObject): string => kubeType(object) ?? 'unknown';

  const remove = (uid: string): boolean => {
    counters.events += 1;
    const existing = objects.get(uid);
    if (existing === undefined) return false;
    const type = typeOf(existing);
    held.set(type, Math.max(0, (held.get(type) ?? 1) - 1));
    objects.delete(uid);
    digests.delete(uid);
    changed.add(uid);
    return true;
  };

  const upsert = (uid: string, object: KubeObject): boolean => {
    counters.events += 1;
    const known = objects.has(uid);
    const type = typeOf(object);
    if (!known && (held.get(type) ?? 0) >= maxPerType) {
      // Refused, not stored: an update to an object already held still lands,
      // so the ceiling bounds the map without freezing the objects inside it.
      counters.dropped += 1;
      refused.set(type, (refused.get(type) ?? 0) + 1);
      return false;
    }
    const pruned = pruneObject(object);
    const digest = canonicalJson(pruned);
    if (digests.get(uid) === digest) return false;
    objects.set(uid, pruned);
    digests.set(uid, digest);
    if (!known) held.set(type, (held.get(type) ?? 0) + 1);
    changed.add(uid);
    return true;
  };

  return {
    apply: (event: WatchEvent): boolean => {
      const uid = uidOf(event.object);
      if (uid === undefined) {
        counters.events += 1;
        return false;
      }
      return event.type === 'DELETED' ? remove(uid) : upsert(uid, event.object);
    },
    all: (): readonly KubeObject[] => [...objects.values()],
    drain: (): readonly string[] => {
      const drained = [...changed];
      changed.clear();
      return drained;
    },
    overflows: (): readonly TypeOverflow[] =>
      [...refused.entries()].map(([type, dropped]) => ({ type, kept: held.get(type) ?? maxPerType, dropped })),
    stats: (): StoreStats => ({ objects: objects.size, events: counters.events, changed: changed.size, dropped: counters.dropped }),
  };
};
