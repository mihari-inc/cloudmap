// SPDX-License-Identifier: MIT

/**
 * Connectors of isometric mode: cloudmap's own orthogonal A* router over the
 * integer cell grid that `./grid.ts` packed.
 *
 * WHY ITS OWN ROUTER. The packer owns the coordinates, and no ELK algorithm can
 * route over coordinates it did not choose: `elk.interactive` only asks an
 * algorithm to "modify the current layout as little as possible" - seeded
 * positions are HINTS, never fixed - and ELK Layered has no route-only mode over
 * fixed coordinates (Libavoid, the one fixed-position router in the ELK catalogue,
 * is not part of elkjs). A second layered pass would therefore move the packed
 * grid (05-TECH-DOC.md section 5.2 item 3). ELK stays strictly the 2D engine.
 *
 * READ, NOT PORTED. Isoflow's use of the `pathfinding` package and WebCola's MIT
 * `src/gridrouter.ts` are references for the idea - a grid A* with a turn penalty,
 * and corridors merged instead of drawn in parallel. No code was taken from either
 * and neither is a dependency of this package.
 *
 * THE FOUR COSTS, and what each one buys:
 *
 * - a step costs 1, so a path is short;
 * - a turn costs {@link TURN_PENALTY} extra, so a diagonal run comes out as two
 *   clean legs rather than a staircase;
 * - entering a cell some other box occupies costs {@link OCCUPIED_PENALTY}, which
 *   is a penalty and not a wall on purpose: a box can be sealed in by its
 *   neighbours, and a connector drawn through a tile is worth more to a reader
 *   than an edge silently dropped. A route that had to do it says so in
 *   {@link GridRoute.crossings}, and the property every other route holds - never
 *   through an occupied cell - is what the penalty buys whenever a way round exists;
 * - a step along a segment an earlier route already used costs only
 *   {@link CORRIDOR_STEP_COST}, so edges heading the same way merge into one
 *   corridor instead of drawing parallel lines one cell apart;
 * - a step outside the packed extent costs {@link MARGIN_PENALTY} extra. The
 *   margin is an escape hatch, not a shortcut: going round the outside and round
 *   the inside often cost exactly the same number of steps, and an isometric
 *   picture draws connectors on the ground plane - one that leaves it reads as a
 *   wire hanging in mid-air.
 *
 * DETERMINISM. Edges are routed in `id` order (the relationship key), the frontier
 * is ordered by `(f, h, state)` over a total order of states, and the corridor
 * discount depends only on the routes committed before. Same grid and same edges
 * in - identical polylines out, whatever order the caller listed them in.
 */
import type { CellPoint, CellRect, CellSize, GridLayout } from './grid.js';

/** What the router needs of a {@link GridLayout}: the boxes and the extent. */
export type RoutableGrid = Pick<GridLayout, 'cells' | 'width' | 'height'>;

/**
 * An edge to route. `id` is the relationship key (`${type}|${from}|${to}`), which
 * is what `PlanEdge.id` carries and what every tie-break below is decided on.
 */
export interface RoutableEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

/** One routed connector, in cell coordinates. */
export interface GridRoute {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** Corner-reduced orthogonal polyline: the points the renderer draws. */
  readonly points: readonly CellPoint[];
  /** Every cell the route passes through, in order; what corridor sharing is measured on. */
  readonly cells: readonly CellPoint[];
  /** Cells of a third box the route had to cross because nothing else was open. */
  readonly crossings: number;
  /** Segments this route took over from an earlier one instead of drawing its own. */
  readonly shared: number;
  /** `true` when the search ran out of budget and an elbow was drawn instead. */
  readonly fallback: boolean;
}

/** What the routing pass did, for logs and perf tracking. */
export interface GridRoutingStats {
  readonly routed: number;
  readonly fallback: number;
  readonly crossings: number;
  readonly sharedSegments: number;
}

/** The router's answer. `unrouted` names the edges it refused, in `id` order. */
export interface GridRouting {
  readonly routes: ReadonlyMap<string, GridRoute>;
  readonly unrouted: readonly string[];
  readonly stats: GridRoutingStats;
}

/** Everything the router lets a caller decide. */
export interface GridRouterOptions {
  readonly turnPenalty?: number;
  readonly occupiedPenalty?: number;
  readonly corridorStepCost?: number;
  /** Extra cost of a step outside the packed extent (default {@link MARGIN_PENALTY}). */
  readonly marginPenalty?: number;
  /** Cells of open space kept around the packed extent, so a route may go round. */
  readonly margin?: number;
  /** Frontier budget per edge; past it the router draws an elbow and says so. */
  readonly maxExpansions?: number;
}

/** A turn costs more than a step, so two clean legs beat a staircase. */
export const TURN_PENALTY = 3;

/** Crossing a box somebody else owns costs more than going round almost anything. */
export const OCCUPIED_PENALTY = 40;

/** A step along an existing corridor is nearly free, so connectors merge. */
export const CORRIDOR_STEP_COST = 0.25;

/** Leaving the ground plane costs more than going round inside it. */
export const MARGIN_PENALTY = 2;

/** Open cells kept around the packed extent. */
export const ROUTER_MARGIN = 2;

/** Frontier budget of one edge. */
export const MAX_EXPANSIONS = 40_000;

/** No direction yet: the start state, which pays no turn penalty on its first step. */
const DIR_NONE = 4;

const DX = [1, -1, 0, 0] as const;
const DY = [0, 0, 1, -1] as const;

/** Item of the frontier; `state` makes the ordering a total one. */
interface HeapItem {
  readonly f: number;
  readonly h: number;
  readonly state: number;
}

const before = (a: HeapItem, b: HeapItem): boolean => (a.f !== b.f ? a.f < b.f : a.h !== b.h ? a.h < b.h : a.state < b.state);

const heapPush = (heap: HeapItem[], item: HeapItem): void => {
  heap.push(item);
  let child = heap.length - 1;
  while (child > 0) {
    const parent = (child - 1) >> 1;
    if (!before(heap[child] as HeapItem, heap[parent] as HeapItem)) break;
    [heap[child], heap[parent]] = [heap[parent] as HeapItem, heap[child] as HeapItem];
    child = parent;
  }
};

const heapPop = (heap: HeapItem[]): HeapItem | undefined => {
  const top = heap[0];
  const last = heap.pop();
  if (top === undefined || last === undefined) return top;
  if (heap.length === 0) return top;
  heap[0] = last;
  let parent = 0;
  for (;;) {
    const left = parent * 2 + 1;
    const right = left + 1;
    let smallest = parent;
    if (left < heap.length && before(heap[left] as HeapItem, heap[smallest] as HeapItem)) smallest = left;
    if (right < heap.length && before(heap[right] as HeapItem, heap[smallest] as HeapItem)) smallest = right;
    if (smallest === parent) break;
    [heap[parent], heap[smallest]] = [heap[smallest] as HeapItem, heap[parent] as HeapItem];
    parent = smallest;
  }
  return top;
};

const insideRect = (rect: CellRect, x: number, y: number): boolean => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;

/** The search window: everything the grid holds, plus a margin to go round the outside. */
interface Window {
  readonly minX: number;
  readonly minY: number;
  readonly w: number;
  readonly h: number;
}

const windowOf = (grid: RoutableGrid, margin: number): Window => {
  const rects = [...grid.cells.values()];
  const minX = rects.reduce((acc, r) => Math.min(acc, r.x), 0) - margin;
  const minY = rects.reduce((acc, r) => Math.min(acc, r.y), 0) - margin;
  const maxX = rects.reduce((acc, r) => Math.max(acc, r.x + r.w), grid.width) + margin;
  const maxY = rects.reduce((acc, r) => Math.max(acc, r.y + r.h), grid.height) + margin;
  return { minX, minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
};

/**
 * Which boxes are obstacles. A container is a floor, not a wall - a connector
 * crossing a VPC is normal, crossing an instance is not - and the layout alone says
 * which is which: paint every box onto the grid largest first, and a box that still
 * owns every one of its cells afterwards is one nothing was drawn inside. A
 * container the estate left empty is therefore an obstacle, which is also what a
 * reader sees: an empty tile with a border round it.
 */
const blockedCells = (grid: RoutableGrid, window: Window): ReadonlyMap<number, string> => {
  const index = (x: number, y: number): number => (y - window.minY) * window.w + (x - window.minX);
  const owner = new Map<number, string>();
  const boxes = [...grid.cells].sort(([aId, a], [bId, b]) => b.w * b.h - a.w * a.h || aId.localeCompare(bId));
  for (const [id, rect] of boxes) {
    for (let y = rect.y; y < rect.y + rect.h; y += 1) for (let x = rect.x; x < rect.x + rect.w; x += 1) owner.set(index(x, y), id);
  }
  const blocked = new Map<number, string>();
  for (const [id, rect] of boxes) {
    let ownsAll = true;
    for (let y = rect.y; y < rect.y + rect.h && ownsAll; y += 1) {
      for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        if (owner.get(index(x, y)) !== id) {
          ownsAll = false;
          break;
        }
      }
    }
    if (!ownsAll) continue;
    for (let y = rect.y; y < rect.y + rect.h; y += 1) for (let x = rect.x; x < rect.x + rect.w; x += 1) blocked.set(index(x, y), id);
  }
  return blocked;
};

/** The cell of `rect` nearest to `(tx, ty)`; ties go to the lower row, then the left column. */
const portCell = (rect: CellRect, tx: number, ty: number): CellPoint => {
  const x = Math.min(Math.max(tx, rect.x), rect.x + rect.w - 1);
  const y = Math.min(Math.max(ty, rect.y), rect.y + rect.h - 1);
  return { x, y };
};

const centreOf = (rect: CellRect): CellPoint => ({ x: rect.x + Math.floor((rect.w - 1) / 2), y: rect.y + Math.floor((rect.h - 1) / 2) });

const segmentKey = (a: CellPoint, b: CellPoint): string =>
  a.y < b.y || (a.y === b.y && a.x <= b.x) ? `${a.x},${a.y}|${b.x},${b.y}` : `${b.x},${b.y}|${a.x},${a.y}`;

/** Drops the cells in the middle of a straight run: what is left are the corners. */
const toPolyline = (cells: readonly CellPoint[]): readonly CellPoint[] =>
  cells.filter((cell, i) => {
    if (i === 0 || i === cells.length - 1) return true;
    const previous = cells[i - 1] as CellPoint;
    const next = cells[i + 1] as CellPoint;
    return !(previous.x === next.x || previous.y === next.y);
  });

/** Two legs between the two ports: what a route falls back to when the search runs out of budget. */
const elbow = (start: CellPoint, goal: CellPoint): readonly CellPoint[] => {
  const cells: CellPoint[] = [];
  const stepX = Math.sign(goal.x - start.x);
  const stepY = Math.sign(goal.y - start.y);
  for (let x = start.x; x !== goal.x; x += stepX) cells.push({ x, y: start.y });
  for (let y = start.y; y !== goal.y; y += stepY) cells.push({ x: goal.x, y });
  cells.push({ x: goal.x, y: goal.y });
  return cells.length === 0 ? [start] : cells;
};

/** Everything one A* run needs, allocated once for the whole pass. */
interface Search {
  readonly window: Window;
  readonly blocked: ReadonlyMap<number, string>;
  readonly g: Float64Array;
  readonly cameFrom: Int32Array;
  readonly stamp: Int32Array;
  /** Segments committed by the routes already placed; mutated as each one lands. */
  readonly used: Set<string>;
  readonly turnPenalty: number;
  readonly occupiedPenalty: number;
  readonly corridorStepCost: number;
  readonly marginPenalty: number;
  readonly extent: CellSize;
  readonly maxExpansions: number;
}

/** A* over `(cell, incoming direction)`; returns the cells of the cheapest path, or `undefined`. */
const search = (run: Search, pass: number, start: CellPoint, goal: CellPoint, fromId: string, toId: string): readonly CellPoint[] | undefined => {
  const { window, blocked } = run;
  const cellIndex = (x: number, y: number): number => (y - window.minY) * window.w + (x - window.minX);
  const inWindow = (x: number, y: number): boolean => x >= window.minX && y >= window.minY && x < window.minX + window.w && y < window.minY + window.h;
  const isBlocked = (x: number, y: number): boolean => {
    const owner = blocked.get(cellIndex(x, y));
    return owner !== undefined && owner !== fromId && owner !== toId;
  };
  const xOf = (cell: number): number => (cell % window.w) + window.minX;
  const yOf = (cell: number): number => Math.floor(cell / window.w) + window.minY;
  // The heuristic is scaled by the cheapest possible step so it stays admissible
  // even when a whole corridor is already there to be reused.
  const heuristic = (x: number, y: number): number => (Math.abs(x - goal.x) + Math.abs(y - goal.y)) * Math.min(1, run.corridorStepCost);

  const startState = cellIndex(start.x, start.y) * 5 + DIR_NONE;
  run.g[startState] = 0;
  run.stamp[startState] = pass;
  run.cameFrom[startState] = -1;
  const heap: HeapItem[] = [];
  heapPush(heap, { f: heuristic(start.x, start.y), h: heuristic(start.x, start.y), state: startState });

  let expansions = 0;
  let goalState = -1;
  while (heap.length > 0) {
    const item = heapPop(heap);
    if (item === undefined) break;
    const state = item.state;
    const cell = Math.floor(state / 5);
    const dir = state % 5;
    const x = xOf(cell);
    const y = yOf(cell);
    if (x === goal.x && y === goal.y) {
      goalState = state;
      break;
    }
    expansions += 1;
    if (expansions > run.maxExpansions) return undefined;
    const g = run.g[state] ?? Number.POSITIVE_INFINITY;
    if (item.f - item.h > g + 1e-9) continue;
    for (let next = 0; next < 4; next += 1) {
      const nx = x + (DX[next] as number);
      const ny = y + (DY[next] as number);
      if (!inWindow(nx, ny)) continue;
      const step = run.used.has(segmentKey({ x, y }, { x: nx, y: ny })) ? run.corridorStepCost : 1;
      const turn = dir !== DIR_NONE && dir !== next ? run.turnPenalty : 0;
      const wall = isBlocked(nx, ny) ? run.occupiedPenalty : 0;
      const off = nx < 0 || ny < 0 || nx >= run.extent.w || ny >= run.extent.h ? run.marginPenalty : 0;
      const tentative = g + step + turn + wall + off;
      const nextState = cellIndex(nx, ny) * 5 + next;
      const known = run.stamp[nextState] === pass ? (run.g[nextState] ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
      if (tentative >= known - 1e-9) continue;
      run.g[nextState] = tentative;
      run.stamp[nextState] = pass;
      run.cameFrom[nextState] = state;
      const h = heuristic(nx, ny);
      heapPush(heap, { f: tentative + h, h, state: nextState });
    }
  }
  if (goalState < 0) return undefined;
  const cells: CellPoint[] = [];
  for (let state = goalState; state >= 0; state = run.cameFrom[state] ?? -1) {
    const cell = Math.floor(state / 5);
    cells.push({ x: xOf(cell), y: yOf(cell) });
  }
  return cells.reverse();
};

/** Cuts the path back to the last cell on the source box and the first one on the target box. */
const trim = (cells: readonly CellPoint[], from: CellRect, to: CellRect): readonly CellPoint[] => {
  let start = 0;
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i] as CellPoint;
    if (insideRect(from, cell.x, cell.y)) start = i;
  }
  let end = cells.length - 1;
  for (let i = start + 1; i < cells.length; i += 1) {
    const cell = cells[i] as CellPoint;
    if (insideRect(to, cell.x, cell.y)) {
      end = i;
      break;
    }
  }
  return cells.slice(start, end + 1);
};

/**
 * Routes every edge over the packed grid. Edges are handled in `id` order, and each
 * one may reuse the corridors of the edges routed before it - which is what merges
 * connectors instead of drawing them one cell apart.
 */
export const routeGrid = (grid: RoutableGrid, edges: readonly RoutableEdge[], options: GridRouterOptions = {}): GridRouting => {
  const margin = options.margin ?? ROUTER_MARGIN;
  const window = windowOf(grid, margin);
  const states = window.w * window.h * 5;
  const run: Search = {
    window,
    blocked: blockedCells(grid, window),
    g: new Float64Array(states),
    cameFrom: new Int32Array(states),
    stamp: new Int32Array(states).fill(-1),
    used: new Set<string>(),
    turnPenalty: options.turnPenalty ?? TURN_PENALTY,
    occupiedPenalty: options.occupiedPenalty ?? OCCUPIED_PENALTY,
    corridorStepCost: options.corridorStepCost ?? CORRIDOR_STEP_COST,
    marginPenalty: options.marginPenalty ?? MARGIN_PENALTY,
    extent: { w: grid.width, h: grid.height },
    maxExpansions: options.maxExpansions ?? MAX_EXPANSIONS,
  };

  const routes = new Map<string, GridRoute>();
  const unrouted: string[] = [];
  let pass = 0;
  let fallbacks = 0;
  let crossings = 0;
  let sharedSegments = 0;

  for (const edge of [...edges].sort((a, b) => a.id.localeCompare(b.id))) {
    const from = grid.cells.get(edge.from);
    const to = grid.cells.get(edge.to);
    if (from === undefined || to === undefined || edge.from === edge.to || routes.has(edge.id)) {
      unrouted.push(edge.id);
      continue;
    }
    const start = portCell(from, centreOf(to).x, centreOf(to).y);
    const goal = portCell(to, centreOf(from).x, centreOf(from).y);
    pass += 1;
    const found = search(run, pass, start, goal, edge.from, edge.to);
    const fallback = found === undefined;
    const cells = trim(found ?? elbow(start, goal), from, to);
    const segments = cells.slice(1).map((cell, i) => segmentKey(cells[i] as CellPoint, cell));
    const shared = segments.filter((segment) => run.used.has(segment)).length;
    const crossed = cells.filter((cell) => {
      const owner = run.blocked.get((cell.y - window.minY) * window.w + (cell.x - window.minX));
      return owner !== undefined && owner !== edge.from && owner !== edge.to;
    }).length;
    for (const segment of segments) run.used.add(segment);
    routes.set(edge.id, {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      points: Object.freeze(toPolyline(cells)),
      cells: Object.freeze(cells),
      crossings: crossed,
      shared,
      fallback,
    });
    fallbacks += fallback ? 1 : 0;
    crossings += crossed;
    sharedSegments += shared;
  }

  return Object.freeze({
    routes,
    unrouted: Object.freeze(unrouted),
    stats: Object.freeze({ routed: routes.size, fallback: fallbacks, crossings, sharedSegments }),
  });
};
