// SPDX-License-Identifier: MIT

/**
 * The aspect-ratio budget of a laid-out scene (05-TECH-DOC.md §5, phase-0 risk
 * table: "one unreadable column").
 *
 * A layout can satisfy every invariant of `sceneViolations()` — nothing
 * overlaps, nothing escapes its parent, every edge is attached — and still be
 * impossible to look at, because ELK's `layered` algorithm orders by edge and
 * not by area: a container whose children carry a handful of sparse edges is
 * spread over one very tall column instead of a grid. `fitToView` then does
 * exactly the right thing with a shape that cannot be shown, and the diagram
 * arrives as a sliver.
 *
 * The three budgets below are what makes that measurable. They are stated in
 * terms of the map's real viewport, measured in the running app: 976 x 567 CSS
 * pixels of canvas.
 */
import { describe, expect, it } from 'vitest';

import type { Rect, SceneGraph, SceneNode } from '../render/scene.js';
import type { Snapshot } from '../model/snapshot.js';
import type { View } from '../model/view.js';
import { INFRASTRUCTURE_PRESET_EXCLUDED_KINDS } from '../model/view.js';
import { importTerraform } from '../iac/detect.js';
import { GOLDEN_TAKEN_AT, loadTfFixture } from '../iac/testing.js';
import { DEFAULT_LEAF_SIZE } from './elk-options.js';
import { layout } from './pipeline.js';
import { loadLayoutFixture, sceneViolations } from './testing.js';

/** The Infrastructure map's drawing surface, measured in the running app. */
export const VIEWPORT = Object.freeze({ width: 976, height: 567 });

/**
 * Height over width of the whole scene. `fitToView` scales by
 * `min(viewport.w / w, viewport.h / h)`, so a scene taller than the viewport's
 * own 0.58:1 wastes the width it does not use: at 2:1 the diagram already
 * occupies only 0.58 / 2 = 29% of the viewport's width and 71% of the pixels
 * are empty margin. Two-to-one is therefore the last shape a reader can still
 * take in at fit-to-view, and the budget.
 */
const SCENE_MAX_ASPECT = 2;

/**
 * Height over width of one container. A container is a panel inside the scene,
 * and n equally-sized tiles always fit a `ceil(sqrt(n))`-column grid, which is
 * about 1:1 — so 3:1 is not a tight budget, it is a whole extra factor of slack
 * for edge routing on top of the shape a grid gives for free. Anything above it
 * is the one-tile-wide column this test exists to catch; the four fixtures the
 * project already considers acceptable peak at 1.29:1.
 */
const CONTAINER_MAX_ASPECT = 3;

/**
 * The narrowest a leaf tile may be drawn before its label stops being a label.
 * A 120-unit tile carries a name, a kind and an icon; below roughly 40 CSS px
 * the name is one or two glyphs and the tile is decoration.
 */
const MIN_TILE_PX = 40;

/** What `fitToView` must be able to pick, given {@link MIN_TILE_PX}. */
const MIN_FIT_SCALE = MIN_TILE_PX / DEFAULT_LEAF_SIZE.width;

/** The scale `fitToView` picks for a scene in {@link VIEWPORT}. */
const fitScale = (bounds: Rect): number => Math.min(VIEWPORT.width / bounds.w, VIEWPORT.height / bounds.h);

/** Height over width; the number both budgets are stated in. */
const aspect = (rect: Rect): number => rect.h / rect.w;

/** Every node that is some other node's parent, with how many children it holds. */
const containersOf = (scene: SceneGraph): readonly { readonly node: SceneNode; readonly children: number }[] => {
  const counts = scene.nodes.reduce<ReadonlyMap<string, number>>(
    (acc, n) => (n.parentId === null ? acc : new Map(acc).set(n.parentId, (acc.get(n.parentId) ?? 0) + 1)),
    new Map<string, number>(),
  );
  return scene.nodes.flatMap((node) => {
    const children = counts.get(node.id);
    return children === undefined ? [] : [{ node, children }];
  });
};

/** Containers over the budget, worst first, as lines a reader can act on. */
const tooTall = (scene: SceneGraph): readonly string[] =>
  containersOf(scene)
    .filter((c) => aspect(c.node.rect) > CONTAINER_MAX_ASPECT)
    .sort((a, b) => aspect(b.node.rect) - aspect(a.node.rect))
    .map(
      (c) =>
        `${c.node.kind} ${c.node.id} is ${c.node.rect.w.toFixed(0)} x ${c.node.rect.h.toFixed(0)} ` +
        `(${aspect(c.node.rect).toFixed(2)}:1) for ${c.children} children`,
    );

/**
 * The app's default view — the `infrastructure` preset of
 * `CloudmapViewsService`, which is what the Infrastructure map draws when
 * nobody has picked anything else.
 */
const INFRASTRUCTURE_PRESET: View = Object.freeze({
  name: 'Infrastructure',
  filter: '',
  groupBy: ['account', 'region', 'vpc', 'subnet'],
  projection: '2d',
  excludedKinds: [...INFRASTRUCTURE_PRESET_EXCLUDED_KINDS],
});

const sceneOf = async (snapshot: Snapshot, view?: View): Promise<SceneGraph> => {
  const { scene } = await layout(
    { resources: snapshot.resources, relationships: snapshot.relationships, ...(view === undefined ? {} : { view }) },
    { seed: 1 },
  );
  return scene;
};

/**
 * The seeded demo estate: 114 resources, 74 relationships — the estate the
 * platform seeds into every demo workspace, imported through the engine's own
 * `importTfShowState` from `apps/platform/src/modules/seed/fixtures/
 * cloudmap-demo.tfstate.json` with the two drifted attributes applied, so this
 * file is byte-for-byte what the running app lays out.
 */
const DEMO_ESTATE = 'layout/seeded-demo-estate.json';

describe('the seeded demo estate fits the aspect-ratio budget', () => {
  const estate = (): Snapshot => loadLayoutFixture(DEMO_ESTATE);

  it('is the estate the app seeds', () => {
    const snapshot = estate();
    expect(snapshot.resources).toHaveLength(114);
    expect(snapshot.relationships).toHaveLength(74);
  });

  it('lays the whole scene out no more than twice as tall as it is wide', async () => {
    const scene = await sceneOf(estate(), INFRASTRUCTURE_PRESET);
    expect(sceneViolations(scene)).toEqual([]);
    expect(aspect(scene.bounds)).toBeLessThanOrEqual(SCENE_MAX_ASPECT);
  });

  it('keeps every container out of the one-tile-wide column', async () => {
    const scene = await sceneOf(estate(), INFRASTRUCTURE_PRESET);
    expect(tooTall(scene)).toEqual([]);
  });

  it('leaves a leaf tile readable at fit-to-view', async () => {
    const scene = await sceneOf(estate(), INFRASTRUCTURE_PRESET);
    const scale = fitScale(scene.bounds);
    expect(scale * DEFAULT_LEAF_SIZE.width).toBeGreaterThanOrEqual(MIN_TILE_PX);
    expect(scale).toBeGreaterThanOrEqual(MIN_FIT_SCALE);
  });

  it('holds the same budget with no view at all, not only under the preset', async () => {
    const scene = await sceneOf(estate());
    expect(aspect(scene.bounds)).toBeLessThanOrEqual(SCENE_MAX_ASPECT);
    expect(tooTall(scene)).toEqual([]);
    expect(fitScale(scene.bounds) * DEFAULT_LEAF_SIZE.width).toBeGreaterThanOrEqual(MIN_TILE_PX);
  });
});

/**
 * The shapes the project already considers acceptable. They pass the budget
 * today, by a wide margin — which is what makes the budget a measurement of the
 * defect and not a new rule the whole suite has to be dragged up to.
 */
describe('the already-acceptable fixtures stay inside the same budget', () => {
  const cases: readonly { readonly name: string; readonly load: () => Promise<Snapshot> }[] = [
    { name: 'layout/vpc-2az-cross-az-cycle', load: async () => loadLayoutFixture('layout/vpc-2az-cross-az-cycle.json') },
    { name: 'snapshots/aws-small', load: async () => loadLayoutFixture('snapshots/aws-small.json') },
    { name: 'snapshots/k8s-cluster', load: async () => loadLayoutFixture('snapshots/k8s-cluster.json') },
    { name: 'snapshots/mixed-declared', load: async () => loadLayoutFixture('snapshots/mixed-declared.json') },
    {
      name: 'tfstate/vpc-2az-6subnets',
      load: async () => (await importTerraform(loadTfFixture('vpc-2az-6subnets.json'), { takenAt: GOLDEN_TAKEN_AT })).snapshot,
    },
  ];

  it.each(cases)('$name', async ({ load }) => {
    const scene = await sceneOf(await load());
    expect(aspect(scene.bounds)).toBeLessThanOrEqual(SCENE_MAX_ASPECT);
    expect(tooTall(scene)).toEqual([]);
    expect(fitScale(scene.bounds) * DEFAULT_LEAF_SIZE.width).toBeGreaterThanOrEqual(MIN_TILE_PX);
  });
});
