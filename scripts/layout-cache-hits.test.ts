// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { cacheHitRate, containerContentHash, containerIndex, driftScan } from './lib/layout-cache-hits.mjs';

/** Two subnets of two instances each, under one VPC, with one intra-subnet edge. */
const estate = () => ({
  resources: [
    { id: 'vpc', parentId: null },
    { id: 'sub-a', parentId: 'vpc' },
    { id: 'sub-b', parentId: 'vpc' },
    { id: 'a1', parentId: 'sub-a' },
    { id: 'a2', parentId: 'sub-a' },
    { id: 'b1', parentId: 'sub-b' },
    { id: 'b2', parentId: 'sub-b' },
  ],
  relationships: [
    { key: 'routes_to|a1|a2', from: 'a1', to: 'a2' },
    { key: 'peers_with|a1|b1', from: 'a1', to: 'b1' },
  ],
});

describe('containerIndex', () => {
  it('indexes every container, the root included, by its direct children', () => {
    const index = containerIndex(estate().resources, estate().relationships);
    expect([...index.keys()].sort()).toEqual(['#root', 'sub-a', 'sub-b', 'vpc']);
    expect(index.get('sub-a')?.childIds).toEqual(['a1', 'a2']);
    expect(index.get('#root')?.childIds).toEqual(['vpc']);
  });

  it('keeps only the edges whose two ends are siblings in that container', () => {
    const index = containerIndex(estate().resources, estate().relationships);
    // `peers_with|a1|b1` crosses two subnets, so it belongs to neither of them.
    expect(index.get('sub-a')?.edgeKeys).toEqual(['routes_to|a1|a2']);
    expect(index.get('sub-b')?.edgeKeys).toEqual([]);
  });
});

describe('containerContentHash', () => {
  it('ignores the order the children and the edges arrive in', () => {
    const one = containerContentHash({ childIds: ['a', 'b'], edgeKeys: ['x', 'y'] });
    expect(one).toBe(containerContentHash({ childIds: ['b', 'a'], edgeKeys: ['y', 'x'] }));
  });

  it('changes when a child or an edge does', () => {
    const base = containerContentHash({ childIds: ['a', 'b'], edgeKeys: [] });
    expect(containerContentHash({ childIds: ['a', 'c'], edgeKeys: [] })).not.toBe(base);
    expect(containerContentHash({ childIds: ['a', 'b'], edgeKeys: ['x'] })).not.toBe(base);
  });
});

describe('driftScan', () => {
  it('recycles the asked-for share of leaves and leaves the container count alone', () => {
    const before = estate();
    const after = driftScan(before.resources, before.relationships, { fraction: 0.5, mode: 'scattered', seed: 7 });
    expect(after.resources).toHaveLength(before.resources.length);
    expect(after.recycled).toBe(2); // 4 leaves, half of them
    expect(after.resources.filter((r) => r.parentId === null)).toHaveLength(1);
  });

  it('is deterministic for one seed and never touches a container', () => {
    const before = estate();
    const once = driftScan(before.resources, before.relationships, { fraction: 0.5, mode: 'scattered', seed: 7 });
    const twice = driftScan(before.resources, before.relationships, { fraction: 0.5, mode: 'scattered', seed: 7 });
    expect(once.resources.map((r) => r.id)).toEqual(twice.resources.map((r) => r.id));
    expect(once.resources.some((r) => r.id === 'sub-a')).toBe(true);
  });

  it('re-points every relationship that named a recycled leaf', () => {
    const before = estate();
    const after = driftScan(before.resources, before.relationships, { fraction: 1, mode: 'scattered', seed: 1 });
    const ids = new Set(after.resources.map((r) => r.id));
    expect(after.relationships).toHaveLength(before.relationships.length);
    for (const edge of after.relationships) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
    }
  });

  it('clusters the churn into as few containers as it can, where scattered spreads it', () => {
    const many = {
      resources: [
        { id: 'vpc', parentId: null },
        ...Array.from({ length: 4 }, (_, s) => ({ id: `sub-${s}`, parentId: 'vpc' })),
        ...Array.from({ length: 4 }, (_, s) => Array.from({ length: 10 }, (_, i) => ({ id: `n-${s}-${i}`, parentId: `sub-${s}` }))).flat(),
      ],
      relationships: [],
    };
    const touched = (next: { resources: readonly { readonly id: string; readonly parentId: string | null }[] }) => {
      const before = new Set(many.resources.map((r) => r.id));
      return new Set(next.resources.filter((r) => !before.has(r.id)).map((r) => r.parentId));
    };
    const clustered = driftScan(many.resources, many.relationships, { fraction: 0.1, mode: 'clustered', seed: 3 });
    const scattered = driftScan(many.resources, many.relationships, { fraction: 0.1, mode: 'scattered', seed: 3 });
    expect(clustered.recycled).toBe(4);
    expect(touched(clustered).size).toBe(1);
    expect(touched(scattered).size).toBeGreaterThan(1);
  });
});

describe('cacheHitRate', () => {
  it('counts a container present with the same key as a hit and a new one as a miss', () => {
    const previous = new Map([['vpc', 'k1'], ['sub-a', 'k2'], ['gone', 'k3']]);
    const current = new Map([['vpc', 'k1'], ['sub-a', 'k2-changed'], ['fresh', 'k4']]);
    const measured = cacheHitRate(previous, current);
    expect(measured).toEqual({ containers: 3, hits: 1, misses: 2, rate: 1 / 3 });
  });

  it('reports a rate of 1 when nothing changed and 0 on an empty scan', () => {
    const keys = new Map([['vpc', 'k1']]);
    expect(cacheHitRate(keys, keys).rate).toBe(1);
    expect(cacheHitRate(keys, new Map()).rate).toBe(0);
  });
});
