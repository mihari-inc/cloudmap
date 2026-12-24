// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CORRIDOR_STEP_COST, MARGIN_PENALTY, OCCUPIED_PENALTY, TURN_PENALTY, routeGrid } from './grid-router.js';
import type { RoutableEdge } from './grid-router.js';
import type { CellPoint, CellRect, GridLayout } from './grid.js';
import { packGrid } from './grid.js';
import type { LayoutPlan, PlanNode } from './types.js';

const planNode = (id: string, kind = 'instance', parentId: string | null = null): PlanNode => ({
  id,
  kind,
  label: id,
  parentId,
  icon: 'lu:box',
  badges: [],
  virtual: false,
});

/** A layout written out by hand: obstacles where the test wants them, no packer in the way. */
const handLayout = (boxes: Readonly<Record<string, CellRect>>, width: number, height: number): GridLayout =>
  Object.freeze({
    cells: new Map(Object.entries(boxes)),
    order: new Map<string, readonly string[]>(),
    hashes: new Map<string, string>(),
    zones: [],
    width,
    height,
  });

const edge = (from: string, to: string): RoutableEdge => ({ id: `routes_to|${from}|${to}`, from, to });

const pointsOf = (routing: { readonly routes: ReadonlyMap<string, { readonly points: readonly CellPoint[] }> }, key: string): readonly CellPoint[] => {
  const route = routing.routes.get(key);
  if (route === undefined) throw new Error(`no route for ${key}`);
  return route.points;
};

const cellsOf = (routing: { readonly routes: ReadonlyMap<string, { readonly cells: readonly CellPoint[] }> }, key: string): readonly CellPoint[] => {
  const route = routing.routes.get(key);
  if (route === undefined) throw new Error(`no route for ${key}`);
  return route.cells;
};

const isOrthogonal = (points: readonly CellPoint[]): boolean =>
  points.every((point, i) => i === 0 || point.x === (points[i - 1] as CellPoint).x || point.y === (points[i - 1] as CellPoint).y);

const inside = (rect: CellRect, point: CellPoint): boolean =>
  point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h;

const segmentsOf = (cells: readonly CellPoint[]): string[] =>
  cells.slice(1).map((cell, i) => {
    const previous = cells[i] as CellPoint;
    const [a, b] = [`${previous.x},${previous.y}`, `${cell.x},${cell.y}`].sort();
    return `${a as string}|${b as string}`;
  });

describe('routeGrid', () => {
  const twoBoxes = handLayout({ a: { x: 0, y: 0, w: 1, h: 1 }, b: { x: 6, y: 4, w: 1, h: 1 } }, 8, 6);

  it('draws an orthogonal polyline between two boxes', () => {
    const routing = routeGrid(twoBoxes, [edge('a', 'b')]);
    const points = pointsOf(routing, 'routes_to|a|b');
    expect(points.length).toBeGreaterThanOrEqual(2);
    expect(isOrthogonal(points)).toBe(true);
    expect(points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
  });

  it('collapses collinear cells into corners', () => {
    const routing = routeGrid(handLayout({ a: { x: 0, y: 0, w: 1, h: 1 }, b: { x: 5, y: 0, w: 1, h: 1 } }, 6, 1), [edge('a', 'b')]);
    expect(pointsOf(routing, 'routes_to|a|b')).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
  });

  it('never crosses an occupied cell when a free way round exists', () => {
    const layout = handLayout(
      {
        a: { x: 0, y: 2, w: 1, h: 1 },
        wall: { x: 3, y: 0, w: 1, h: 5 },
        b: { x: 7, y: 2, w: 1, h: 1 },
      },
      9,
      7,
    );
    const routing = routeGrid(layout, [edge('a', 'b')]);
    const wall = layout.cells.get('wall') as CellRect;
    expect(cellsOf(routing, 'routes_to|a|b').filter((cell) => inside(wall, cell))).toEqual([]);
    expect(routing.routes.get('routes_to|a|b')?.crossings).toBe(0);
  });

  it('crosses a wall only when it is walled in, and says so', () => {
    // `a` sits in a sealed room: the router still returns a path, flagged as crossing.
    const layout = handLayout(
      {
        a: { x: 1, y: 1, w: 1, h: 1 },
        n: { x: 0, y: 0, w: 3, h: 1 },
        s: { x: 0, y: 2, w: 3, h: 1 },
        w: { x: 0, y: 1, w: 1, h: 1 },
        e: { x: 2, y: 1, w: 1, h: 1 },
        b: { x: 6, y: 1, w: 1, h: 1 },
      },
      8,
      4,
    );
    const route = routeGrid(layout, [edge('a', 'b')]).routes.get('routes_to|a|b');
    expect(route?.crossings).toBeGreaterThan(0);
    expect(isOrthogonal(route?.points ?? [])).toBe(true);
  });

  it('prefers a straight run to a staircase because a turn costs more than a step', () => {
    expect(TURN_PENALTY).toBeGreaterThan(1);
    const routing = routeGrid(handLayout({ a: { x: 0, y: 0, w: 1, h: 1 }, b: { x: 4, y: 3, w: 1, h: 1 } }, 6, 5), [edge('a', 'b')]);
    // One corner: the cheapest orthogonal path between two diagonal boxes has exactly two legs.
    expect(pointsOf(routing, 'routes_to|a|b')).toHaveLength(3);
  });

  it('merges two edges onto one shared corridor instead of drawing parallel lines', () => {
    expect(CORRIDOR_STEP_COST).toBeLessThan(1);
    const layout = handLayout(
      {
        a: { x: 0, y: 0, w: 1, h: 1 },
        b: { x: 0, y: 4, w: 1, h: 1 },
        far: { x: 12, y: 2, w: 1, h: 1 },
      },
      14,
      6,
    );
    const routing = routeGrid(layout, [edge('a', 'far'), edge('b', 'far')]);
    const first = new Set(segmentsOf(cellsOf(routing, 'routes_to|a|far')));
    const shared = segmentsOf(cellsOf(routing, 'routes_to|b|far')).filter((segment) => first.has(segment));
    expect(shared.length).toBeGreaterThanOrEqual(6);
    expect(routing.stats.sharedSegments).toBeGreaterThanOrEqual(6);
  });

  it('draws parallel lines once the corridor discount is taken away', () => {
    // The control run for the test above: same grid, same edges, discount off.
    const layout = handLayout(
      {
        a: { x: 0, y: 0, w: 1, h: 1 },
        b: { x: 0, y: 4, w: 1, h: 1 },
        far: { x: 12, y: 2, w: 1, h: 1 },
      },
      14,
      6,
    );
    const edges = [edge('a', 'far'), edge('b', 'far')];
    expect(routeGrid(layout, edges, { corridorStepCost: 1 }).stats.sharedSegments).toBe(0);
    expect(routeGrid(layout, edges).stats.sharedSegments).toBeGreaterThanOrEqual(6);
  });

  it('crosses the wall once the occupied penalty is taken away', () => {
    // The control run for "never crosses an occupied cell": the detour is longer in
    // steps, so only the penalty makes the router take it.
    const layout = handLayout(
      { a: { x: 0, y: 2, w: 1, h: 1 }, wall: { x: 3, y: 0, w: 1, h: 5 }, b: { x: 7, y: 2, w: 1, h: 1 } },
      9,
      7,
    );
    expect(routeGrid(layout, [edge('a', 'b')], { occupiedPenalty: 0 }).routes.get('routes_to|a|b')?.crossings).toBeGreaterThan(0);
    expect(routeGrid(layout, [edge('a', 'b')]).routes.get('routes_to|a|b')?.crossings).toBe(0);
  });

  it('stays on the ground plane when going round outside costs the same', () => {
    expect(MARGIN_PENALTY).toBeGreaterThan(0);
    const layout = handLayout(
      { a: { x: 0, y: 2, w: 1, h: 1 }, wall: { x: 3, y: 0, w: 1, h: 5 }, b: { x: 7, y: 2, w: 1, h: 1 } },
      9,
      7,
    );
    const cells = cellsOf(routeGrid(layout, [edge('a', 'b')]), 'routes_to|a|b');
    expect(cells.filter((cell) => cell.x < 0 || cell.y < 0 || cell.x >= 9 || cell.y >= 7)).toEqual([]);
  });

  it('is deterministic whatever order the edges arrive in', () => {
    const layout = handLayout(
      { a: { x: 0, y: 0, w: 1, h: 1 }, b: { x: 8, y: 5, w: 1, h: 1 }, c: { x: 0, y: 5, w: 1, h: 1 }, d: { x: 8, y: 0, w: 1, h: 1 } },
      10,
      7,
    );
    const edges = [edge('a', 'b'), edge('c', 'd'), edge('a', 'd')];
    const forward = routeGrid(layout, edges);
    const backward = routeGrid(layout, [...edges].reverse());
    expect(JSON.stringify([...backward.routes])).toEqual(JSON.stringify([...forward.routes]));
  });

  it('gives identical paths across runs on a packed estate', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 9 }), fc.integer({ min: 0, max: 9 })), { minLength: 1, maxLength: 8 }), (pairs) => {
        const plan: LayoutPlan = {
          nodes: [planNode('vpc', 'network'), ...Array.from({ length: 10 }, (_, i) => planNode(`n${i}`, 'instance', 'vpc'))],
          edges: [],
          hiddenNodes: 0,
          summaryNodes: 0,
        };
        const layout = packGrid(plan);
        const edges = pairs.filter(([from, to]) => from !== to).map(([from, to]) => edge(`n${from}`, `n${to}`));
        const once = routeGrid(layout, edges);
        const twice = routeGrid(layout, edges);
        expect(JSON.stringify([...twice.routes])).toEqual(JSON.stringify([...once.routes]));
        for (const route of once.routes.values()) expect(isOrthogonal(route.points)).toBe(true);
      }),
      { numRuns: 30 },
    );
  });

  it('starts on the source box and ends on the target box', () => {
    const routing = routeGrid(twoBoxes, [edge('a', 'b')]);
    const points = pointsOf(routing, 'routes_to|a|b');
    const [first] = points;
    const last = points[points.length - 1];
    if (first === undefined || last === undefined) throw new Error('two endpoints expected');
    expect(inside(twoBoxes.cells.get('a') as CellRect, first)).toBe(true);
    expect(inside(twoBoxes.cells.get('b') as CellRect, last)).toBe(true);
  });

  it('reports an edge it cannot place instead of inventing one', () => {
    const routing = routeGrid(twoBoxes, [edge('a', 'ghost'), edge('a', 'a')]);
    expect(routing.routes.size).toBe(0);
    expect([...routing.unrouted]).toEqual(['routes_to|a|a', 'routes_to|a|ghost']);
  });

  it('charges the documented penalties', () => {
    expect(OCCUPIED_PENALTY).toBeGreaterThan(TURN_PENALTY);
  });

  it('is a pure function of its inputs', () => {
    const layout = handLayout({ a: { x: 0, y: 0, w: 1, h: 1 }, b: { x: 4, y: 2, w: 1, h: 1 } }, 6, 4);
    const edges = Object.freeze([Object.freeze(edge('a', 'b'))]);
    const before = JSON.stringify({ cells: [...layout.cells], edges });
    routeGrid(layout, edges);
    expect(JSON.stringify({ cells: [...layout.cells], edges })).toEqual(before);
  });
});
