// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { ElkRunner } from './types.js';
import type { Rect } from '../render/scene.js';
import { createHash } from 'node:crypto';
import { renderSvg } from '../render/svg.js';
import { buildPlan } from './group.js';
import { CELL_SIZE, gridGeometry, gridOrderFromCachedPositions, gridOrderFromPositions } from './grid-geometry.js';
import { GRID_ROOT_ID } from './grid.js';
import { layout } from './pipeline.js';
import { buildEstate, edge } from './testing.js';

const estate = buildEstate([
  { id: 'acct', kind: 'account' },
  { id: 'vpc', kind: 'network', parent: 'acct' },
  { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
  { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
  ...Array.from({ length: 4 }, (_, i) => ({ id: `a${i}`, kind: 'instance', parent: 'sub-a', zone: 'eu-west-1a' })),
  ...Array.from({ length: 4 }, (_, i) => ({ id: `b${i}`, kind: 'instance', parent: 'sub-b', zone: 'eu-west-1b' })),
]);

const relationships = [edge('a0', 'b0'), edge('a1', 'a2'), edge('b1', 'a3')];

/** A runner that fails the test if the iso path ever reaches ELK. */
const forbiddenRunner: ElkRunner = {
  run: () => Promise.reject(new Error('ELK must not be called on the isometric path')),
};

const strictlyInside = (rect: Rect, x: number, y: number): boolean =>
  x > rect.x && x < rect.x + rect.w && y > rect.y && y < rect.y + rect.h;

/** Samples a segment densely enough that a crossing of one cell cannot slip through. */
const samples = (ax: number, ay: number, bx: number, by: number): readonly (readonly [number, number])[] => {
  const steps = Math.max(2, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / (CELL_SIZE / 4)));
  return Array.from({ length: steps + 1 }, (_, i) => [ax + ((bx - ax) * i) / steps, ay + ((by - ay) * i) / steps] as const);
};

describe('grid geometry', () => {
  it('scales every packed cell by the cell size and keeps route points on cell centres', () => {
    const { geometry, grid, routing } = gridGeometry(buildPlan({ resources: estate, relationships }));
    const cell = grid.cells.get('a0');
    const rect = geometry.rects.get('a0');
    expect(cell).toBeDefined();
    expect(rect).toEqual({ x: cell!.x * CELL_SIZE, y: cell!.y * CELL_SIZE, w: cell!.w * CELL_SIZE, h: cell!.h * CELL_SIZE });
    expect(routing.unrouted).toEqual([]);
    for (const [id, route] of geometry.routes) {
      const points = routing.routes.get(id)?.points ?? [];
      expect(route).toEqual(points.map((p) => [(p.x + 0.5) * CELL_SIZE, (p.y + 0.5) * CELL_SIZE]));
    }
  });

  it('keeps routes that leave the packed extent, negative coordinates included', () => {
    const { geometry } = gridGeometry(buildPlan({ resources: estate, relationships }));
    // The router may use `margin` cells outside the extent; clamping them away
    // would bend an orthogonal detour back through the boxes it went round.
    const all = [...geometry.routes.values()].flat();
    expect(all.length).toBeGreaterThan(0);
    expect(all.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  });
});

describe('isometric layout path', () => {
  it('draws orthogonal connectors that never cross an occupied leaf', async () => {
    const { scene, stats } = await layout({ resources: estate, relationships }, { projection: 'iso', runner: forbiddenRunner });
    expect(stats.straightEdges).toBe(0);
    const leaves = new Map(scene.nodes.filter((n) => n.kind === 'instance').map((n) => [n.id, n.rect] as const));
    for (const sceneEdge of scene.edges) {
      expect(sceneEdge.points.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < sceneEdge.points.length; i += 1) {
        const [ax, ay] = sceneEdge.points[i - 1]!;
        const [bx, by] = sceneEdge.points[i]!;
        // Axis-aligned: exactly one coordinate moves. A diagonal here is the starburst.
        expect(ax === bx || ay === by).toBe(true);
        for (const [id, rect] of leaves) {
          if (id === sceneEdge.from || id === sceneEdge.to) continue;
          for (const [sx, sy] of samples(ax, ay, bx, by)) expect(strictlyInside(rect, sx, sy)).toBe(false);
        }
      }
    }
  });

  it('never reaches ELK', async () => {
    // The runner rejects, so a single ELK call would surface as a rejected layout.
    await expect(layout({ resources: estate, relationships }, { projection: 'iso', runner: forbiddenRunner })).resolves.toBeDefined();
  });

  it('reuses the packed order when the previous packing is fed back', async () => {
    const first = await layout({ resources: estate, relationships }, { projection: 'iso', runner: forbiddenRunner });
    expect(first.gridOrder).toBeDefined();
    const second = await layout(
      { resources: estate, relationships },
      {
        projection: 'iso',
        runner: forbiddenRunner,
        previousPositions: first.positions,
        ...(first.gridOrder === undefined ? {} : { previousGrid: first.gridOrder }),
      },
    );
    expect(second.positions).toEqual(first.positions);
  });

  /**
   * This used to be asserted as "the order read back out of the positions IS the
   * order it packed", on two containers of this eleven-node estate where it
   * happens to hold. It does not hold in general and it did not hold on the real
   * estate: the frame was wrong for every nested node, and reading order is not
   * the packer's order wherever a container has zones or uneven shelves. What is
   * true is asserted here instead - the cells come back, the order is a candidate
   * that is checked before it is trusted. `grid-stability.test.ts` measures the
   * consequence on the 114-resource fixture.
   */
  it('recovers the packer own cells from a cached position map, in absolute cells', async () => {
    const first = await layout({ resources: estate, relationships }, { projection: 'iso', runner: forbiddenRunner });
    const plan = buildPlan({ resources: estate, relationships });
    const packed = gridGeometry(plan).grid.cells;
    const recovered = gridOrderFromPositions(first.positions, plan).cells ?? new Map();

    // A nested node is the whole point: its stored box is relative to its parent,
    // and dividing that by the cell size used to answer an offset, not a cell.
    expect(recovered.get('a0')).toEqual(packed.get('a0'));
    expect(recovered.get('sub-a')).toEqual(packed.get('sub-a'));
    for (const [id, cell] of packed) {
      if (id === GRID_ROOT_ID) continue;
      expect(recovered.get(id)).toEqual(cell);
    }
  });

  it('refuses a recovered order that does not draw the cells it was read from', async () => {
    const first = await layout({ resources: estate, relationships }, { projection: 'iso', runner: forbiddenRunner });
    const plan = buildPlan({ resources: estate, relationships });
    // Read back from the run's own positions, the candidate order must be
    // accepted - it demonstrably draws them.
    expect(gridOrderFromCachedPositions(first.positions, plan)).toBeDefined();

    // Read back from a map that says every box sits at the origin, it cannot be:
    // no order packs a container into one cell, so seeding is declined.
    const flattened = Object.fromEntries(
      Object.entries(first.positions).map(([id, box]) => [id, { ...box, x: 0, y: 0 }]),
    );
    expect(gridOrderFromCachedPositions(flattened, plan)).toBeUndefined();
  });
});

describe('two-dimensional layout path', () => {
  /**
   * The rewiring must not move one pixel of the 2D map. This digest was taken
   * from the ELK path BEFORE `packGrid` was wired in; if a deliberate 2D change
   * ever lands, re-take it in the same way and say so in the commit.
   */
  const BASELINE_SVG_SHA256 = 'badac8e3a036b7f4a945ccf258d5722bc56ea7ff54ec473687aa506a6ae9868b';

  it('is byte-identical to the pre-grid ELK rendering', async () => {
    const { scene } = await layout({ resources: estate, relationships });
    const svg = renderSvg(scene);
    expect(createHash('sha256').update(svg).digest('hex')).toBe(BASELINE_SVG_SHA256);
  });
});
