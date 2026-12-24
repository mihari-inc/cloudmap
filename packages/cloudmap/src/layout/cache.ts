// SPDX-License-Identifier: MIT

/**
 * Layout cache: the small contract a host implements to keep a layout between
 * runs, plus a deterministic key builder and an in-process LRU.
 *
 * WHY THE VALUE IS NOT JUST POSITIONS.
 *
 * It was, and it did not work. Positions alone cannot restate a layout, because
 * the isometric packer's placement is a function of an ORDER — children walked
 * in edge-affinity order onto shelves — and an order is not a function of the
 * boxes it produced. Reading the boxes back and sorting them top-left-first
 * recovers a plausible order, not the one that was used; fed to the packer as
 * if it were, it re-flowed containers that had not changed. Measured on the
 * 114-node seeded demo estate, an IDENTICAL re-scan through the cache moved 103
 * of 114 drawn boxes and never settled (103, 35, 34, 35, 3), and on a two-
 * resource change a seeded run moved 101 survivors against 2 unseeded: the
 * cache was actively harmful. See `./grid-stability.test.ts`.
 *
 * So the cache carries the packing itself. A value is either
 *
 *  - a bare {@link PositionMap}, exactly as before, or
 *  - a {@link LayoutCacheEntry}: those same positions plus the
 *    {@link SerializedGridOrder} the isometric packer produced.
 *
 * BACKWARDS COMPATIBILITY IS THE CONSTRAINT, not an afterthought — hosts
 * implement this interface and they are not in this repository. The order
 * travels as an OPTIONAL THIRD ARGUMENT of `set`, so a host that declared
 * `set(key, positions)` still satisfies the type (a shorter parameter list
 * always does) and still runs, just dropping an argument it never reads. On the
 * way back, a host that returns a bare `PositionMap` is understood exactly as
 * it is today and degrades to {@link gridOrderFromPositions} — the best-effort
 * recovery, now at least in the right coordinate frame. Nothing throws, and a
 * 2D host is untouched either way: only the isometric path packs.
 *
 * A value is read with {@link asLayoutCacheEntry}, which tells the two shapes
 * apart structurally rather than by a tag, so a host can store plain JSON
 * (`{ positions, grid }`) in a column without importing anything from here.
 */
import { canonicalJson, sha256Hex } from '../model/ids.js';
import type { SerializedGridOrder } from './grid-geometry.js';
import type { LayoutPosition, PositionMap } from './types.js';

/** Positions plus the packing that produced them. What a host should store now. */
export interface LayoutCacheEntry {
  /** Parent-relative boxes — the same shape `LayoutOptions.previousPositions` takes. */
  readonly positions: PositionMap;
  /** The isometric packing, absent on the 2D path (ELK has no order to keep). */
  readonly grid?: SerializedGridOrder;
}

/** What a `get` may answer: the new entry, or the bare map hosts stored before it. */
export type LayoutCacheValue = PositionMap | LayoutCacheEntry;

/**
 * What a host must provide to persist layouts. Both methods may be async.
 *
 * `set` takes the packing as a third argument rather than folding it into the
 * second: replacing `positions` with a wrapper would have silently corrupted
 * every existing host, which iterates the second argument as a map of boxes.
 */
export interface LayoutCache {
  get(key: string): LayoutCacheValue | undefined | Promise<LayoutCacheValue | undefined>;
  set(key: string, positions: PositionMap, grid?: SerializedGridOrder): void | Promise<void>;
}

const isLayoutPosition = (value: unknown): value is LayoutPosition =>
  typeof value === 'object' &&
  value !== null &&
  ['x', 'y', 'width', 'height'].every((field) => typeof (value as Record<string, unknown>)[field] === 'number');

/**
 * Normalises whatever a host returned into an entry.
 *
 * The two shapes are told apart without a version tag, so that a host can keep
 * a hand-written JSON column. The only ambiguity is a node whose id is literally
 * `positions`; that is resolved by looking at the value, since a node's entry is
 * a box with numeric `x`/`y`/`width`/`height` and an entry's `positions` is a map
 * of such boxes and has none of those fields itself.
 */
export const asLayoutCacheEntry = (value: LayoutCacheValue | undefined): LayoutCacheEntry | undefined => {
  if (value === undefined || value === null) return undefined;
  const candidate = (value as LayoutCacheEntry).positions;
  if (typeof candidate === 'object' && candidate !== null && !isLayoutPosition(candidate)) {
    const grid = (value as LayoutCacheEntry).grid;
    return { positions: candidate, ...(grid === undefined || grid === null ? {} : { grid }) };
  }
  return { positions: value as PositionMap };
};

/** The facts a cache key is derived from. */
export interface LayoutCacheKeyInput {
  /** Snapshot or container content hash — what changes when the drawn content changes. */
  readonly contentHash: string;
  readonly filter?: string;
  readonly groupBy?: readonly string[];
  readonly view?: string;
  readonly projection?: string;
  readonly engine?: string;
  readonly strategy?: string;
}

/** Prefix of every key, so a host can namespace its store. */
export const LAYOUT_CACHE_PREFIX = 'cloudmap.layout.v1';

/**
 * Deterministic cache key for one layout: `cloudmap.layout.v1:<sha256>` over the
 * view, filter, group-by, projection, engine and content hash. Field order and
 * absent fields never change the key for the same logical input.
 */
export const layoutCacheKey = async (input: LayoutCacheKeyInput): Promise<string> => {
  const canonical = canonicalJson({
    contentHash: input.contentHash,
    engine: input.engine ?? 'elk',
    filter: input.filter ?? '',
    groupBy: [...(input.groupBy ?? [])],
    projection: input.projection ?? '2d',
    strategy: input.strategy ?? 'auto',
    view: input.view ?? '',
  });
  return `${LAYOUT_CACHE_PREFIX}:${await sha256Hex(canonical)}`;
};

/** Options of {@link createMemoryLayoutCache}. */
export interface MemoryLayoutCacheOptions {
  /** Maximum entries kept; the least recently used one is evicted (default 32). */
  readonly maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 32;

/** A {@link LayoutCache} that also reports what it holds. */
export interface MemoryLayoutCache extends LayoutCache {
  get(key: string): LayoutCacheValue | undefined;
  set(key: string, positions: PositionMap, grid?: SerializedGridOrder): void;
  /** Keys held, least recently used first. */
  keys(): readonly string[];
  clear(): void;
}

/**
 * In-process LRU cache — what the CLI and tests use. Stored maps are copied on
 * the way in and out, so a caller can never mutate what the cache holds.
 *
 * A run that had no packing to remember (the 2D path) reads back as the bare
 * `PositionMap` it always did, so this stays the reference implementation of
 * BOTH shapes a host may store rather than quietly requiring the new one.
 */
export const createMemoryLayoutCache = (options: MemoryLayoutCacheOptions = {}): MemoryLayoutCache => {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const entries = new Map<string, LayoutCacheEntry>();
  return {
    get: (key) => {
      const hit = entries.get(key);
      if (hit === undefined) return undefined;
      entries.delete(key);
      entries.set(key, hit);
      return hit.grid === undefined ? { ...hit.positions } : { positions: { ...hit.positions }, grid: hit.grid };
    },
    set: (key, positions, grid) => {
      entries.delete(key);
      entries.set(key, { positions: { ...positions }, ...(grid === undefined ? {} : { grid }) });
      const overflow = entries.size - maxEntries;
      for (const stale of [...entries.keys()].slice(0, Math.max(0, overflow))) entries.delete(stale);
    },
    keys: () => [...entries.keys()],
    clear: () => entries.clear(),
  };
};
