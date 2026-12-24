// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { LAYOUT_CACHE_PREFIX, asLayoutCacheEntry, createMemoryLayoutCache, layoutCacheKey } from './cache.js';
import type { SerializedGridOrder } from './grid-geometry.js';

const positions = { a: { x: 1, y: 2, width: 3, height: 4 } };

describe('layoutCacheKey', () => {
  it('is stable for the same input and prefixed', async () => {
    const input = { contentHash: 'abc', filter: 'kind=instance', groupBy: ['vpc'], view: 'default' };
    const first = await layoutCacheKey(input);
    expect(first).toBe(await layoutCacheKey({ ...input }));
    expect(first.startsWith(`${LAYOUT_CACHE_PREFIX}:`)).toBe(true);
  });

  it('changes with the content hash, the filter, the grouping and the engine', async () => {
    const base = { contentHash: 'abc', filter: 'a=1', groupBy: ['vpc'] };
    const keys = await Promise.all([
      layoutCacheKey(base),
      layoutCacheKey({ ...base, contentHash: 'abd' }),
      layoutCacheKey({ ...base, filter: 'a=2' }),
      layoutCacheKey({ ...base, groupBy: ['subnet'] }),
      layoutCacheKey({ ...base, engine: 'dagre' }),
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('treats an absent optional field as its default', async () => {
    expect(await layoutCacheKey({ contentHash: 'x' })).toBe(
      await layoutCacheKey({ contentHash: 'x', filter: '', groupBy: [], projection: '2d', engine: 'elk', strategy: 'auto' }),
    );
  });
});

describe('createMemoryLayoutCache', () => {
  it('returns what was stored without sharing the object', () => {
    const cache = createMemoryLayoutCache();
    cache.set('k', positions);
    const read = cache.get('k');
    expect(read).toEqual(positions);
    expect(read).not.toBe(positions);
  });

  it('misses on an unknown key', () => {
    expect(createMemoryLayoutCache().get('nope')).toBeUndefined();
  });

  it('evicts the least recently used entry', () => {
    const cache = createMemoryLayoutCache({ maxEntries: 2 });
    cache.set('a', positions);
    cache.set('b', positions);
    cache.get('a');
    cache.set('c', positions);
    expect(cache.keys()).toEqual(['a', 'c']);
    expect(cache.get('b')).toBeUndefined();
  });
});

const packing: SerializedGridOrder = { order: { '#grid': ['a'] }, cells: { a: { x: 1, y: 2, w: 1, h: 1 } } };

describe('the cache value', () => {
  it('reads a bare position map back as an entry, which is what every host stored before', () => {
    // The compatibility case: a `get` written against the old interface answers
    // a map of boxes and must keep meaning exactly what it meant.
    expect(asLayoutCacheEntry(positions)).toEqual({ positions });
    expect(asLayoutCacheEntry(undefined)).toBeUndefined();
  });

  it('reads an entry back whole', () => {
    expect(asLayoutCacheEntry({ positions, grid: packing })).toEqual({ positions, grid: packing });
  });

  it('is not confused by a node whose id is "positions"', () => {
    // The two shapes are told apart by looking at the value: a node's entry is a
    // box with numeric x/y/width/height, an entry's `positions` is a map of them.
    const awkward = { positions: { x: 1, y: 2, width: 3, height: 4 } };
    expect(asLayoutCacheEntry(awkward)).toEqual({ positions: awkward });
  });

  it('carries the packing through the in-process cache, and omits it when there is none', () => {
    const cache = createMemoryLayoutCache();
    cache.set('with', positions, packing);
    cache.set('without', positions);
    expect(cache.get('with')).toEqual({ positions, grid: packing });
    expect(cache.get('without')).toEqual(positions);
  });
});
