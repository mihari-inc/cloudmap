// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { Rect, SceneGraph } from '../render/scene.js';
import type { Snapshot } from '../model/snapshot.js';
import type { View } from '../model/view.js';
import type { Pin, PinMap } from './pin.js';
import { importTerraform } from '../iac/detect.js';
import { GOLDEN_TAKEN_AT, loadTfFixture } from '../iac/testing.js';
import { BAND_LABEL_GUTTER } from './build-scene.js';
import { createMemoryLayoutCache, layoutCacheKey } from './cache.js';
import { layout } from './pipeline.js';
import { SUMMARY_THRESHOLD, VISIBLE_NODE_CAP, summaryNodeId } from './summarise.js';
import { buildEstate, edge, layoutFixtureExists, loadLayoutFixture, sceneViolations } from './testing.js';

const view = (partial: Partial<View>): View => ({
  name: 'v',
  filter: '',
  groupBy: [],
  projection: '2d',
  excludedKinds: [],
  ...partial,
});

const estate = buildEstate([
  { id: 'acct', kind: 'account' },
  { id: 'vpc', kind: 'network', parent: 'acct' },
  { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
  { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
  ...Array.from({ length: 4 }, (_, i) => ({ id: `a${i}`, kind: 'instance', parent: 'sub-a', zone: 'eu-west-1a' })),
  ...Array.from({ length: 4 }, (_, i) => ({ id: `b${i}`, kind: 'instance', parent: 'sub-b', zone: 'eu-west-1b' })),
]);

const relationships = [edge('a0', 'b0'), edge('a1', 'a2')];

/** The perf budget of `docs/perf.md`: a default view lays out well under 3 s. */
const BUDGET_MS = 3000;

/** Megabytes of regenerable data, so not committed: `pnpm run gen:synthetic` writes it. */
const PERF_FIXTURE = 'perf/synthetic-2k.json';

/** Set by `vitest.config.ts` under `--coverage`: an instrumented run is not a timing measurement. */
const INSTRUMENTED = process.env['CLOUDMAP_V8_COVERAGE'] === '1';

const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w;

/** Two rectangles sharing any area at all — what a band must never do to a sibling band. */
const intersects = (a: Rect, b: Rect): boolean => overlaps(a, b) && a.y < b.y + b.h && b.y < a.y + a.h;

const bandsOf = (scene: SceneGraph, containerId: string) => scene.bands.filter((b) => b.containerId === containerId);

/** Half a pixel of tolerance, like `sceneViolations`. */
const EPSILON = 0.5;
const spans = (outer: Rect, inner: Rect): boolean =>
  inner.x >= outer.x - EPSILON && inner.x + inner.w <= outer.x + outer.w + EPSILON;

describe('layout', () => {
  it('produces a valid scene', async () => {
    const { scene, stats } = await layout({ resources: estate, relationships });
    expect(sceneViolations(scene)).toEqual([]);
    expect(scene.nodes).toHaveLength(estate.length);
    expect(scene.edges).toHaveLength(relationships.length);
    expect(scene.projection).toBe('2d');
    expect(stats.engine).toBe('elk');
    expect(stats.strategy).toBe('single');
    expect(scene.bounds.w).toBeGreaterThan(0);
  });

  it('is deterministic: two runs with the same seed give the identical scene', async () => {
    const first = await layout({ resources: estate, relationships }, { seed: 1 });
    const second = await layout({ resources: estate, relationships }, { seed: 1 });
    expect(second.scene).toEqual(first.scene);
    expect(second.positions).toEqual(first.positions);
  });

  it('returns parent-relative positions that can be fed back', async () => {
    const { scene, positions } = await layout({ resources: estate, relationships });
    const child = scene.nodes.find((n) => n.id === 'a0');
    const parent = scene.nodes.find((n) => n.id === 'sub-a');
    expect(positions['a0']?.x).toBeCloseTo((child?.rect.x ?? 0) - (parent?.rect.x ?? 0), 6);
    expect(positions['a0']?.width).toBeCloseTo(child?.rect.w ?? 0, 6);
  });

  it('reproduces the layout exactly when seeded with its own positions', async () => {
    const before = await layout({ resources: estate, relationships }, { seed: 1 });
    const again = await layout({ resources: estate, relationships }, { seed: 1, previousPositions: before.positions });
    expect(again.positions).toEqual(before.positions);
  });

  it('leaves the untouched containers alone when one leaf moves', async () => {
    const zones = ['eu-west-1a', 'eu-west-1b', 'eu-west-1c'];
    const wide = buildEstate([
      { id: 'vpc', kind: 'network' },
      ...zones.map((zone, i) => ({ id: `s${i}`, kind: 'subnet', parent: 'vpc', zone })),
      ...zones.flatMap((zone, i) => Array.from({ length: 3 }, (_, j) => ({ id: `s${i}-i${j}`, kind: 'instance', parent: `s${i}`, zone }))),
    ]);
    const before = await layout({ resources: wide }, { seed: 1 });
    const moved = wide.map((r) => (r.id === 's0-i2' ? { ...r, parentId: 's1', placement: { zone: zones[1] } } : r));
    const after = await layout({ resources: moved }, { seed: 1, previousPositions: before.positions });
    const changed = Object.keys(before.positions).filter((id) => {
      const a = before.positions[id];
      const b = after.positions[id];
      return b === undefined || a?.x !== b.x || a?.y !== b.y;
    });
    // The third subnet took no part in the move and must not have moved either.
    expect(changed.filter((id) => id.startsWith('s2'))).toEqual([]);
    expect(changed.length).toBeLessThanOrEqual(Math.ceil(wide.length / 2));
    expect(after.scene.nodes.find((n) => n.id === 's0-i2')?.parentId).toBe('s1');
  });

  it('collapses more than 40 leaves of one kind into a summary node', async () => {
    const big = buildEstate([
      { id: 'vpc', kind: 'network' },
      { id: 'sub', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
      ...Array.from({ length: SUMMARY_THRESHOLD + 5 }, (_, i) => ({ id: `i${i}`, kind: 'instance', parent: 'sub' })),
    ]);
    const { scene, stats } = await layout({ resources: big });
    const summary = scene.nodes.find((n) => n.id === summaryNodeId('sub', 'instance'));
    expect(summary?.summary).toEqual({ of: 'instance', count: SUMMARY_THRESHOLD + 5 });
    expect(stats.summaryNodes).toBe(1);
    expect(sceneViolations(scene)).toEqual([]);
  });

  it('honours the view filter and grouping', async () => {
    const { scene } = await layout({ resources: estate, relationships }, {});
    expect(scene.nodes.some((n) => n.kind === 'instance')).toBe(true);
    const grouped = await layout({ resources: estate, relationships, view: view({ groupBy: ['zone'] }) });
    expect(grouped.scene.nodes.filter((n) => n.summary === undefined && n.kind === 'zone')).not.toHaveLength(0);
    expect(sceneViolations(grouped.scene)).toEqual([]);
  });

  it('reads and writes the layout cache', async () => {
    const cache = createMemoryLayoutCache();
    await layout({ resources: estate, relationships }, { cache, cacheKey: 'k' });
    expect(cache.keys()).toEqual(['k']);
    const seeded = await layout({ resources: estate, relationships }, { cache, cacheKey: 'k' });
    expect(sceneViolations(seeded.scene)).toEqual([]);
  });

  it('switches to per-container passes when summarisation cannot reach the cap', async () => {
    // One instance per subnet: no group is collapsible, so the plan stays above
    // the cap and the strategy has to change.
    const wide = buildEstate([
      { id: 'vpc', kind: 'network' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, kind: 'subnet', parent: 'vpc', zone: `eu-west-1${'ab'[i % 2]}` })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `s${i}-i`, kind: 'instance', parent: `s${i}` })),
    ]);
    const { stats, scene } = await layout({ resources: wide }, { visibleNodeCap: 6, strategy: 'auto' });
    expect(stats.strategy).toBe('per-container');
    expect(sceneViolations(scene)).toEqual([]);
    expect(scene.nodes).toHaveLength(wide.length);
  });

  it('lays a bag of unconnected tiles out as a grid, not a one-tile-wide column', async () => {
    // ELK layered gives unconnected nodes one layer: 20 tiles came out 152 units
    // wide and 20 tiles tall, and a real estate has subnets of 60.
    const bag = buildEstate([
      { id: 'sub', kind: 'subnet' },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `i${i}`, kind: 'instance', parent: 'sub' })),
    ]);
    const { scene } = await layout({ resources: bag }, { seed: 1 });
    const sub = scene.nodes.find((n) => n.id === 'sub')?.rect ?? { x: 0, y: 0, w: 1, h: 1 };
    expect(sub.h / sub.w).toBeLessThan(6);
    const columns = new Set(scene.nodes.filter((n) => n.parentId === 'sub').map((n) => n.rect.x));
    expect(columns.size).toBeGreaterThan(1);
    expect(sceneViolations(scene)).toEqual([]);
  });

  it('routes cross-container edges as straight connectors in per-container mode', async () => {
    const { scene, stats } = await layout({ resources: estate, relationships }, { strategy: 'per-container' });
    expect(sceneViolations(scene)).toEqual([]);
    expect(stats.straightEdges).toBeGreaterThan(0);
    expect(scene.edges.every((e) => e.points.length >= 2)).toBe(true);
  });
});

describe('availability-zone bands', () => {
  const fixture = loadLayoutFixture('layout/vpc-2az-cross-az-cycle.json');
  const vpcId = fixture.resources.find((r) => r.kind === 'network')?.id ?? '';

  it('lays the cross-AZ-cycle fixture out with one contiguous band per zone', async () => {
    const { scene, stats } = await layout({ resources: fixture.resources, relationships: fixture.relationships }, { seed: 1 });
    expect(sceneViolations(scene)).toEqual([]);
    const bands = bandsOf(scene, vpcId);
    expect(bands.map((b) => b.zone)).toEqual(['eu-west-1a', 'eu-west-1b']);
    expect(overlaps(bands[0]!.rect, bands[1]!.rect)).toBe(false);
    expect(stats.usedPartitionFallback).toBe(false);
    for (const band of bands) {
      const inZone = scene.nodes.filter((n) => n.parentId === vpcId && fixture.resources.find((r) => r.id === n.id)?.placement?.zone === band.zone);
      expect(inZone.length).toBeGreaterThan(0);
      for (const node of inZone) {
        expect(node.rect.x).toBeGreaterThanOrEqual(band.rect.x);
        expect(node.rect.x + node.rect.w).toBeLessThanOrEqual(band.rect.x + band.rect.w);
      }
    }
  });

  it('leaves the band label a gutter no child paints over', async () => {
    // The renderer writes the zone name inside the band's top edge. Children are
    // drawn after the band, so anything starting less than a label height below
    // that edge covers the name.
    const { scene } = await layout({ resources: fixture.resources, relationships: fixture.relationships }, { seed: 1 });
    const bands = bandsOf(scene, vpcId);
    expect(bands).not.toHaveLength(0);
    for (const band of bands) {
      const inZone = scene.nodes.filter((n) => n.parentId === vpcId && fixture.resources.find((r) => r.id === n.id)?.placement?.zone === band.zone);
      for (const node of inZone) {
        expect(node.rect.y - band.rect.y).toBeGreaterThanOrEqual(BAND_LABEL_GUTTER - EPSILON);
      }
    }
  });

  it('produces the same bands through the documented partition fallback', async () => {
    const { scene, stats } = await layout(
      { resources: fixture.resources, relationships: fixture.relationships },
      { seed: 1, partitionFallback: 'always' },
    );
    expect(sceneViolations(scene)).toEqual([]);
    expect(stats.usedPartitionFallback).toBe(true);
    const bands = bandsOf(scene, vpcId);
    expect(bands.map((b) => b.zone)).toEqual(['eu-west-1a', 'eu-west-1b']);
    expect(overlaps(bands[0]!.rect, bands[1]!.rect)).toBe(false);
    // Every relationship is drawn but the reciprocal `peers_with` pair, which is
    // one connector: the reverse direction used to be routed 899 px around the
    // whole VPC to span an 82 px gap, striking a band label on the way.
    expect(scene.edges).toHaveLength(fixture.relationships.length - 1);
  });

  it('draws one connector for a reciprocal pair, not one per direction', async () => {
    const { scene } = await layout({ resources: fixture.resources, relationships: fixture.relationships }, { seed: 1 });
    const peers = scene.edges.filter((e) => e.kind === 'peers_with');
    const reciprocal = fixture.relationships.filter((r) => r.type === 'peers_with');
    expect(reciprocal).toHaveLength(2);
    expect(peers).toHaveLength(1);
    expect(sceneViolations(scene)).toEqual([]);
  });
});

/**
 * The subnet-dense VPC of the golden set: one VPC, two zones, three subnets each
 * and no edge at all — the shape that tells a real partitioned layout from a
 * layered one that happens to separate the zones because its edges do.
 */
describe('a VPC with two zones of three subnets', () => {
  const fixture = async (): Promise<{ readonly snapshot: Snapshot; readonly vpcId: string }> => {
    const { snapshot } = await importTerraform(loadTfFixture('vpc-2az-6subnets.json'), { takenAt: GOLDEN_TAKEN_AT });
    return { snapshot, vpcId: snapshot.resources.find((r) => r.kind === 'network')?.id ?? '' };
  };

  /** One contiguous band per zone, each holding exactly the subnets of that zone. */
  const expectZoneBands = (scene: SceneGraph, snapshot: Snapshot, vpcId: string): void => {
    expect(sceneViolations(scene)).toEqual([]);
    const bands = bandsOf(scene, vpcId);
    expect(bands.map((b) => b.zone)).toEqual(['eu-west-1a', 'eu-west-1b']);
    expect(overlaps(bands[0]!.rect, bands[1]!.rect)).toBe(false);
    expect(intersects(bands[0]!.rect, bands[1]!.rect)).toBe(false);
    const zoneOf = new Map(snapshot.resources.map((r) => [r.id, r.placement?.zone]));
    for (const band of bands) {
      const expected = snapshot.resources
        .filter((r) => r.parentId === vpcId && r.placement?.zone === band.zone)
        .map((r) => r.id)
        .sort();
      expect(expected).toHaveLength(3);
      const inside = scene.nodes
        .filter((n) => n.parentId === vpcId && spans(band.rect, n.rect))
        .map((n) => n.id)
        .sort();
      expect(inside).toEqual(expected);
      // A band that touches a subnet of another zone asserts a false membership.
      const foreign = scene.nodes.filter((n) => zoneOf.get(n.id) !== undefined && zoneOf.get(n.id) !== band.zone && intersects(band.rect, n.rect));
      expect(foreign.map((n) => n.id)).toEqual([]);
    }
  };

  it('draws one contiguous band per zone under the dagre engine', async () => {
    const { snapshot, vpcId } = await fixture();
    const { scene } = await layout({ resources: snapshot.resources, relationships: snapshot.relationships }, { seed: 1, engine: 'dagre' });
    expectZoneBands(scene, snapshot, vpcId);
  });

  /**
   * elkjs 0.12 honours `partitioning.activate` only on the graph its layered
   * algorithm is actually run on, so the option set on a nested VPC node is
   * ignored: under one `INCLUDE_CHILDREN` pass the six edge-less subnets land in
   * a single interleaved layer and the two bands overlap. The pipeline therefore
   * checks the bands it is about to draw and, when they lie, re-runs the
   * container through the documented partition fallback, which lays it out as a
   * graph of its own so the option lands where ELK reads it.
   */
  it('draws one contiguous band per zone under the ELK engine', async () => {
    const { snapshot, vpcId } = await fixture();
    const { scene, stats } = await layout({ resources: snapshot.resources, relationships: snapshot.relationships }, { seed: 1 });
    expectZoneBands(scene, snapshot, vpcId);
    expect(stats.usedPartitionFallback).toBe(true);
  });

  it('never draws a band that would lie, even with the fallback switched off', async () => {
    const { snapshot, vpcId } = await fixture();
    const { scene } = await layout(
      { resources: snapshot.resources, relationships: snapshot.relationships },
      { seed: 1, partitionFallback: 'never' },
    );
    expect(sceneViolations(scene)).toEqual([]);
    // An unbanded column is honest; a mislabelled band is not.
    expect(bandsOf(scene, vpcId)).toEqual([]);
  });
});

/**
 * The Kubernetes fixture nests a Deployment > ReplicaSet > Pod, and `member_of`
 * edges restate that containment. ELK has no geometry for an edge between a node
 * and the box it sits in: it drew a 21 px arrow 117 px from its own source,
 * hanging over blank namespace whitespace, and a 16 px stub across a title row.
 */
describe('a relationship between a node and its own ancestor', () => {
  const fixture = loadLayoutFixture('snapshots/k8s-cluster.json');

  const ancestorsOf = (parentOf: ReadonlyMap<string, string | null>, id: string): readonly string[] => {
    const chain: string[] = [];
    let cursor = parentOf.get(id) ?? null;
    while (cursor !== null && !chain.includes(cursor)) {
      chain.push(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    return chain;
  };

  it('is not drawn at all, because the nesting already draws it', async () => {
    const { scene } = await layout({ resources: fixture.resources, relationships: fixture.relationships }, { seed: 1 });
    expect(sceneViolations(scene)).toEqual([]);
    const parentOf = new Map(scene.nodes.map((n) => [n.id, n.parentId]));
    const nested = scene.edges.filter(
      (e) => ancestorsOf(parentOf, e.from).includes(e.to) || ancestorsOf(parentOf, e.to).includes(e.from),
    );
    expect(nested.map((e) => `${e.kind} ${e.from} -> ${e.to}`)).toEqual([]);
    // The edges that do say something new are still there.
    expect(scene.edges.map((e) => e.kind).sort()).toEqual(['exposes', 'routes_to', 'routes_to', 'runs_on']);
  });
});

describe.skipIf(!layoutFixtureExists(PERF_FIXTURE))('the 2k perf fixture', () => {
  it('lays out inside the visible-node cap', async () => {
    const fixture = loadLayoutFixture(PERF_FIXTURE);
    const { scene, stats } = await layout({ resources: fixture.resources, relationships: fixture.relationships }, { seed: 1 });
    expect(sceneViolations(scene)).toEqual([]);
    expect(stats.visibleNodes).toBeLessThanOrEqual(VISIBLE_NODE_CAP);
    expect(stats.summaryNodes).toBeGreaterThan(0);
    expect(stats.hiddenNodes).toBeGreaterThan(0);
    expect(stats.strategy).toBe('single');
  }, 30_000);

  it.skipIf(INSTRUMENTED)('lays out under the budget', async () => {
    const fixture = loadLayoutFixture(PERF_FIXTURE);
    const started = Date.now();
    await layout({ resources: fixture.resources, relationships: fixture.relationships }, { seed: 1 });
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
  }, 30_000);
});

describe('dagre engine', () => {
  it('produces a valid scene', async () => {
    const { scene, stats } = await layout({ resources: estate, relationships }, { engine: 'dagre' });
    expect(stats.engine).toBe('dagre');
    expect(sceneViolations(scene)).toEqual([]);
    expect(scene.nodes).toHaveLength(estate.length);
    expect(scene.edges).toHaveLength(relationships.length);
  });

  it('draws zone bands too', async () => {
    const { scene } = await layout({ resources: estate, relationships }, { engine: 'dagre' });
    const bands = bandsOf(scene, 'vpc');
    expect(bands.map((b) => b.zone)).toEqual(['eu-west-1a', 'eu-west-1b']);
    expect(overlaps(bands[0]!.rect, bands[1]!.rect)).toBe(false);
  });

  it('is selected by CLOUDMAP_LAYOUT_ENGINE', async () => {
    const previous = process.env['CLOUDMAP_LAYOUT_ENGINE'];
    process.env['CLOUDMAP_LAYOUT_ENGINE'] = 'dagre';
    try {
      const { stats } = await layout({ resources: estate, relationships });
      expect(stats.engine).toBe('dagre');
    } finally {
      if (previous === undefined) delete process.env['CLOUDMAP_LAYOUT_ENGINE'];
      else process.env['CLOUDMAP_LAYOUT_ENGINE'] = previous;
    }
  });
});

describe('pins', () => {
  /** `layout` reads the view a pin was made in from `input.view`; these runs pass none, so it is the empty name. */
  const VIEW_ID = '';
  const PINNED_AT = 1_700_000_000_000;

  const pinOf = (parentId: string | null, x: number, y: number, over: Partial<Pin> = {}): Pin => ({
    viewId: VIEW_ID,
    parentId,
    box: { x, y, width: 120, height: 64 },
    pinnedAt: PINNED_AT,
    ...over,
  });

  const rectOf = (scene: SceneGraph, id: string): Rect => scene.nodes.find((n) => n.id === id)?.rect ?? { x: 0, y: 0, w: 0, h: 0 };

  it('changes nothing whatsoever when the host holds no pin', async () => {
    const plain = await layout({ resources: estate, relationships }, { seed: 1 });
    const empty = await layout({ resources: estate, relationships }, { seed: 1, pins: {} });
    expect(empty.scene).toEqual(plain.scene);
    expect(empty.positions).toEqual(plain.positions);
    expect(empty.stats).toEqual(plain.stats);
    expect(plain.stats.appliedPins).toBe(0);
    expect(plain.stats.stalePins).toBe(0);
    expect(plain.stats.absentPins).toBe(0);
  });

  it('puts a pinned node back where the user dropped it', async () => {
    const before = await layout({ resources: estate, relationships }, { seed: 1 });
    const pins: PinMap = { a0: pinOf('sub-a', 300, 200) };
    const after = await layout({ resources: estate, relationships }, { seed: 1, pins });
    expect(after.stats.appliedPins).toBe(1);
    // A pin is parent-relative, like every `PositionMap` entry; the scene is absolute.
    const parent = rectOf(after.scene, 'sub-a');
    const node = rectOf(after.scene, 'a0');
    expect(node.x - parent.x).toBeCloseTo(300, 2);
    expect(node.y - parent.y).toBeCloseTo(200, 2);
    expect(node.x).not.toBeCloseTo(rectOf(before.scene, 'a0').x, 2);
    expect(sceneViolations(after.scene)).toEqual([]);
  });

  it('never invalidates a cached layout: a pin is not an ELK input', async () => {
    const key = await layoutCacheKey({ contentHash: 'estate-1' });
    const plainCache = createMemoryLayoutCache();
    const pinnedCache = createMemoryLayoutCache();
    const plain = await layout({ resources: estate, relationships }, { seed: 1, cache: plainCache, cacheKey: key });
    const pinned = await layout(
      { resources: estate, relationships },
      { seed: 1, cache: pinnedCache, cacheKey: key, pins: { a0: pinOf('sub-a', 300, 200) } },
    );
    // The same key - a run reaches the same entry whether it carries pins or not -
    // and the same value: the drag is applied on top of the hit, never baked into it,
    // so a second host sharing the cache does not inherit this user's hand placement.
    expect(pinnedCache.keys()).toEqual([key]);
    expect(pinnedCache.get(key)).toEqual(plainCache.get(key));
    expect(pinned.positions).toEqual(plain.positions);
    // The drawn scene did move, though - that is the whole point of the pass.
    expect(pinned.scene).not.toEqual(plain.scene);
  });

  it('records a pin whose node was reparented as stale, and leaves the node alone', async () => {
    const plain = await layout({ resources: estate, relationships }, { seed: 1 });
    // `a0` sits under `sub-a`; the drag happened when it was under `sub-b`.
    const stale = await layout({ resources: estate, relationships }, { seed: 1, pins: { a0: pinOf('sub-b', 300, 200) } });
    expect(stale.stats).toEqual({ ...plain.stats, stalePins: 1 });
    expect(stale.scene).toEqual(plain.scene);
    expect(stale.positions).toEqual(plain.positions);
  });

  it('records a pin made in another view as stale', async () => {
    const plain = await layout({ resources: estate, relationships }, { seed: 1 });
    const other = await layout(
      { resources: estate, relationships },
      { seed: 1, pins: { a0: pinOf('sub-a', 300, 200, { viewId: 'another-view' }) } },
    );
    expect(other.stats).toEqual({ ...plain.stats, stalePins: 1 });
    expect(other.scene).toEqual(plain.scene);
  });

  it('records a pin whose node is not in this run as absent, and keeps the scene intact', async () => {
    const plain = await layout({ resources: estate, relationships }, { seed: 1 });
    const absent = await layout({ resources: estate, relationships }, { seed: 1, pins: { nowhere: pinOf('sub-a', 300, 200) } });
    expect(absent.stats).toEqual({ ...plain.stats, absentPins: 1 });
    expect(absent.scene).toEqual(plain.scene);
  });

  it('is still deterministic: the same input, pins and seed give the identical scene twice', async () => {
    const pins: PinMap = { a0: pinOf('sub-a', 300, 200), b0: pinOf('sub-b', 40, 160) };
    const first = await layout({ resources: estate, relationships }, { seed: 1, pins });
    const second = await layout({ resources: estate, relationships }, { seed: 1, pins });
    expect(second.scene).toEqual(first.scene);
    expect(second.positions).toEqual(first.positions);
    expect(second.stats).toEqual(first.stats);
    expect(first.stats.appliedPins).toBe(2);
  });
});
