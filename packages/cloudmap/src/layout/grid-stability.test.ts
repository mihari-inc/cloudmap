// SPDX-License-Identifier: MIT

/**
 * What "the isometric map is stable across a re-scan" has to mean, measured on
 * the estate the app actually draws rather than on a hand-built toy.
 *
 * The property tested here is the one a reader perceives: between two scans, a
 * surviving box is in the same place on screen. It is therefore measured on the
 * SCENE rectangles (absolute, post-projection), not on the parent-relative
 * `PositionMap` — a child whose whole container slid keeps its relative box and
 * would read as "did not move" while having moved across the page.
 *
 * Four claims, in the order they matter:
 *  1. An identical re-scan through the cache moves nothing at all.
 *  2. Repeating that re-scan converges instead of oscillating.
 *  3. On a small change, seeding the cache beats not seeding it — strictly when
 *     the change reorders survivors, and never worse otherwise.
 *  4. A host that stores positions and nothing else is never worse off either.
 *
 * The numbers this replaced: an identical re-scan moved 103 of 114 drawn boxes
 * and cycled (103, 35, 34, 35, 3), and a two-resource removal moved 101
 * survivors seeded against 2 unseeded — the cache was harmful.
 */
import { describe, expect, it } from 'vitest';

import type { ElkRunner, LayoutResult, PositionMap } from './types.js';
import type { LayoutCache } from './cache.js';
import type { Rect } from '../render/scene.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import { createMemoryLayoutCache } from './cache.js';
import { buildPlan } from './group.js';
import { layout } from './pipeline.js';
import { loadLayoutFixture } from './testing.js';

/** The 114-resource estate the platform seeds into every demo workspace. */
const DEMO_ESTATE = 'layout/seeded-demo-estate.json';

/** One key for every run here: the host decides freshness, the engine only reads it. */
const CACHE_KEY = 'cloudmap.layout.v1:stability';

/** A runner that fails the test if the iso path ever reaches ELK. */
const forbiddenRunner: ElkRunner = {
  run: () => Promise.reject(new Error('ELK must not be called on the isometric path')),
};

const estate = (): Snapshot => loadLayoutFixture(DEMO_ESTATE);

/** One change of the estate: its resources, its relationships, and what moved it. */
interface Change {
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
}

/** The estate minus two leaves, and minus every relationship that touched them. */
const withoutTwoLeaves = (snapshot: Snapshot): Change => {
  const gone = new Set(snapshot.resources.filter((r) => r.kind === 'instance').slice(0, 2).map((r) => r.id));
  return {
    resources: snapshot.resources.filter((r) => !gone.has(r.id)),
    relationships: snapshot.relationships.filter((rel) => !gone.has(rel.from) && !gone.has(rel.to)),
  };
};

/**
 * The estate plus two top-level resources whose ids sort before every existing
 * one. This is the change the packer's `previous` exists for: the root has 65
 * children, so two more is under the re-order threshold, but they sort first and
 * would push every sibling along one slot if the order were re-derived.
 */
const withTwoTopLevelArrivals = (snapshot: Snapshot): Change => {
  const plan = buildPlan({ resources: snapshot.resources, relationships: snapshot.relationships });
  const top = new Set(plan.nodes.filter((node) => node.parentId === null).map((node) => node.id));
  const template = snapshot.resources.find((r) => top.has(r.id) && r.kind === 'bucket');
  if (template === undefined) throw new Error('fixture no longer holds a top-level bucket to clone');
  const arrivals = [0, 1].map(
    (i): Resource => ({ ...template, id: `0aaanew${i}`, urn: `${template.urn}-aaa-${i}`, name: `aaa-new-${i}` }),
  );
  return { resources: [...snapshot.resources, ...arrivals], relationships: snapshot.relationships };
};

const isoLayout = async (change: Change, cache?: LayoutCache): Promise<LayoutResult> =>
  layout(
    { resources: [...change.resources], relationships: [...change.relationships] },
    {
      projection: 'iso',
      runner: forbiddenRunner,
      ...(cache === undefined ? {} : { cache, cacheKey: CACHE_KEY }),
    },
  );

const rectsOf = (result: LayoutResult): ReadonlyMap<string, Rect> =>
  new Map(result.scene.nodes.map((node) => [node.id, node.rect] as const));

/** Ids drawn in both scenes whose rectangle is not where it was. */
const movedNodes = (before: ReadonlyMap<string, Rect>, after: ReadonlyMap<string, Rect>): readonly string[] =>
  [...before]
    .filter(([id, was]) => {
      const now = after.get(id);
      return now !== undefined && (now.x !== was.x || now.y !== was.y || now.w !== was.w || now.h !== was.h);
    })
    .map(([id]) => id);

const movedCount = (before: LayoutResult, after: LayoutResult): number => movedNodes(rectsOf(before), rectsOf(after)).length;

/**
 * A host of the shape every host had before the packing could be stored: it
 * keeps the positions and drops the third argument, exactly as a two-parameter
 * `set` does at runtime.
 */
const positionsOnlyCache = (): LayoutCache => {
  const store = new Map<string, PositionMap>();
  return {
    get: (key: string) => store.get(key),
    set: (key: string, positions: PositionMap) => {
      store.set(key, { ...positions });
    },
  };
};

describe('isometric layout stability across a re-scan', () => {
  it('moves nothing at all when the very same estate is scanned again through the cache', async () => {
    const cache = createMemoryLayoutCache();
    const snapshot = estate();
    const first = await isoLayout(snapshot, cache);
    const second = await isoLayout(snapshot, cache);

    expect(rectsOf(second).size).toBe(rectsOf(first).size);
    expect(movedNodes(rectsOf(first), rectsOf(second))).toEqual([]);
  });

  it('converges instead of oscillating when the re-scan is repeated', async () => {
    const cache = createMemoryLayoutCache();
    const snapshot = estate();
    let previous = await isoLayout(snapshot, cache);
    const counts: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const next = await isoLayout(snapshot, cache);
      counts.push(movedCount(previous, next));
      previous = next;
    }
    // A fixed point, not a cycle: every further scan is a no-op.
    expect(counts).toEqual([0, 0, 0, 0, 0]);
  });

  it('holds every survivor still when two top-level resources arrive, which an unseeded run does not', async () => {
    const snapshot = estate();
    const cache = createMemoryLayoutCache();
    const before = await isoLayout(snapshot, cache);
    const changed = withTwoTopLevelArrivals(snapshot);

    // Same key on purpose: the host decides when a cache is stale, and the
    // question here is what the engine does with a hit that no longer matches.
    const seeded = await isoLayout(changed, cache);
    const unseeded = await isoLayout(changed);

    // The inequality is the guarantee. A magic number would only record today's
    // packer; what must never regress is that seeding beats not seeding.
    expect(movedCount(before, seeded)).toBeLessThan(movedCount(before, unseeded));
    expect(movedCount(before, seeded)).toBe(0);
  });

  it('is never worse than an unseeded run when two resources disappear', async () => {
    const snapshot = estate();
    const cache = createMemoryLayoutCache();
    const before = await isoLayout(snapshot, cache);
    const changed = withoutTwoLeaves(snapshot);

    const seeded = await isoLayout(changed, cache);
    const unseeded = await isoLayout(changed);

    // Not a strict inequality, and it would be dishonest to assert one: a
    // removal does not re-order anything, so the unseeded pack already places
    // every survivor where the seeded one does. What the seed must never do is
    // move MORE than no seed at all - which is precisely what it used to do.
    expect(movedCount(before, seeded)).toBeLessThanOrEqual(movedCount(before, unseeded));
  });
});

describe('a host that stores positions and nothing else', () => {
  it('still re-scans an unchanged estate without moving anything', async () => {
    const cache = positionsOnlyCache();
    const snapshot = estate();
    const first = await isoLayout(snapshot, cache);
    const second = await isoLayout(snapshot, cache);
    expect(movedNodes(rectsOf(first), rectsOf(second))).toEqual([]);
  });

  it('is never worse than laying out with no cache at all', async () => {
    const cache = positionsOnlyCache();
    const snapshot = estate();
    const before = await isoLayout(snapshot, cache);
    const changed = withoutTwoLeaves(snapshot);

    const seeded = await isoLayout(changed, cache);
    const unseeded = await isoLayout(changed);

    // The order read back out of boxes is a guess, and an unproven guess is
    // dropped rather than fed to the packer - so the worst this host can do is
    // the unseeded layout, never the re-flow it used to get.
    expect(movedCount(before, seeded)).toBeLessThanOrEqual(movedCount(before, unseeded));
  });
});
