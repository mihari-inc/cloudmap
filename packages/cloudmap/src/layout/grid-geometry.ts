// SPDX-License-Identifier: MIT

/**
 * The grid path from a plan to a {@link Geometry}: pack the boxes onto the cell
 * lattice, route the edges through the free cells, then scale both into layout
 * units.
 *
 * This is the isometric alternative to the ELK path. ELK returns continuous
 * coordinates and diagonal edge sections, which an isometric projection turns
 * into a starburst of connectors radiating across the drawing; `packGrid` and
 * `routeGrid` produce a floor plan with orthogonal corridors instead. Everything
 * downstream is unchanged: `buildScene` already prefers `Geometry.routes` over a
 * centre-to-centre line, so producing the geometry is the whole job.
 */
import type { Point, Geometry } from './geometry.js';
import type { CellRect, GridLayout, GridOrder } from './grid.js';
import type { GridRouterOptions, GridRouting } from './grid-router.js';
import type { LayoutPlan, PositionMap } from './types.js';
import type { Rect } from '../render/scene.js';
import { GRID_ROOT_ID, packGrid } from './grid.js';
import { routeGrid } from './grid-router.js';

/**
 * Layout units in one grid cell.
 *
 * A cell must hold one default leaf tile, which `elk-options.ts` sizes at
 * 120x64, so 120 is the smallest square that fits one. Square is the point: a
 * cell footprint is what `DEFAULT_ASPECT` is a ratio of, so a non-square cell
 * would make the packer aim at one shape and draw another.
 */
export const CELL_SIZE = 120;

/** What {@link gridGeometry} lets a caller decide. Every field is optional. */
export interface GridGeometryOptions {
  /** The previous run's packing, which is what keeps a survivor in its slot. */
  readonly previous?: GridOrder;
  /** Target width/height ratio of a packed block, in cells. */
  readonly aspect?: number;
  /** Layout units per cell (default {@link CELL_SIZE}). */
  readonly cellSize?: number;
  /** Passed straight to the router. */
  readonly router?: GridRouterOptions;
}

/** A packed, routed and scaled layout: what the pipeline needs, and the two raws behind it. */
export interface GridGeometryResult {
  readonly geometry: Geometry;
  /** Feed this back as {@link GridGeometryOptions.previous} on the next scan. */
  readonly grid: GridLayout;
  readonly routing: GridRouting;
}

const scaleRect = (cell: CellRect, cellSize: number): Rect => ({
  x: cell.x * cellSize,
  y: cell.y * cellSize,
  w: cell.w * cellSize,
  h: cell.h * cellSize,
});

/**
 * Packs `plan` onto the cell lattice, routes its edges around the boxes and
 * returns the absolute geometry of both.
 *
 * Route points are cell CENTRES, which is why the half cell is added: a corner
 * of an orthogonal route sits in the middle of the corridor it turns in, and
 * a point on a box's port cell then lands on that box's own centre line. The
 * router is allowed a margin of cells outside the packed extent, so a point may
 * be negative; nothing here clamps it, because clamping would fold a detour back
 * through the boxes it was routed around.
 */
export const gridGeometry = (plan: LayoutPlan, options: GridGeometryOptions = {}): GridGeometryResult => {
  const cellSize = options.cellSize ?? CELL_SIZE;
  const grid = packGrid(plan, {
    ...(options.previous === undefined ? {} : { previous: options.previous }),
    ...(options.aspect === undefined ? {} : { aspect: options.aspect }),
  });
  const routing = routeGrid(grid, plan.edges, options.router ?? {});

  const rects = new Map<string, Rect>();
  for (const [id, cell] of grid.cells) rects.set(id, scaleRect(cell, cellSize));

  const routes = new Map<string, readonly Point[]>();
  for (const [id, route] of routing.routes) {
    const points = route.points.map(({ x, y }): Point => [(x + 0.5) * cellSize, (y + 0.5) * cellSize]);
    // Fewer than two points is not a polyline; `buildScene` then draws the
    // centre-to-centre fallback and counts the edge as straight, which is what
    // an unroutable edge should look like.
    if (points.length >= 2) routes.set(id, points);
  }

  return { geometry: { rects, routes }, grid, routing };
};

/**
 * A {@link GridOrder} in plain JSON, so a host can put one in a column next to
 * the positions it already stores. `Map` does not survive `JSON.stringify` and
 * a cache is almost always a database row, so the wire shape is records.
 */
export interface SerializedGridOrder {
  /** Container id -> its children, in the order the packer laid them out. */
  readonly order: Readonly<Record<string, readonly string[]>>;
  /** Node id -> its absolute cell rectangle. */
  readonly cells: Readonly<Record<string, CellRect>>;
  /** Container id -> the content hash the packer stamped it with. */
  readonly hashes?: Readonly<Record<string, string>>;
}

/** The JSON form of a packing, ready to hand to {@link LayoutCache.set}. */
export const serializeGridOrder = (grid: GridOrder): SerializedGridOrder => ({
  order: Object.fromEntries([...grid.order].map(([id, ids]) => [id, [...ids]])),
  cells: Object.fromEntries([...(grid.cells ?? new Map())]),
  ...(grid.hashes === undefined ? {} : { hashes: Object.fromEntries([...grid.hashes]) }),
});

/** Inverse of {@link serializeGridOrder}. Host data, so every field is re-validated. */
export const gridOrderFromSerialized = (value: SerializedGridOrder): GridOrder => {
  const order = new Map<string, readonly string[]>();
  for (const [id, ids] of Object.entries(value.order ?? {})) {
    // A host round-trips this through JSON; anything that is not a list of
    // strings is dropped rather than fed to the packer as an order.
    if (Array.isArray(ids) && ids.every((child) => typeof child === 'string')) order.set(id, [...ids]);
  }
  const cells = new Map<string, CellRect>();
  for (const [id, cell] of Object.entries(value.cells ?? {})) {
    if (isCellRect(cell)) cells.set(id, { x: cell.x, y: cell.y, w: cell.w, h: cell.h });
  }
  const hashes = new Map<string, string>();
  for (const [id, hash] of Object.entries(value.hashes ?? {})) {
    if (typeof hash === 'string') hashes.set(id, hash);
  }
  return { order, cells, hashes };
};

const isCellRect = (value: unknown): value is CellRect =>
  typeof value === 'object' &&
  value !== null &&
  ['x', 'y', 'w', 'h'].every((field) => Number.isFinite((value as Record<string, unknown>)[field]));

/** True when every cell the previous run remembered came back in the same place. */
const reproduces = (packed: ReadonlyMap<string, CellRect>, remembered: ReadonlyMap<string, CellRect>): boolean => {
  for (const [id, was] of remembered) {
    const now = packed.get(id);
    // A node that left the estate is not evidence either way; only a survivor
    // that landed somewhere else disproves the candidate order.
    if (now === undefined) continue;
    if (now.x !== was.x || now.y !== was.y || now.w !== was.w || now.h !== was.h) return false;
  }
  return true;
};

/**
 * The packing to seed the next run with when all a host stored was positions:
 * the guess of {@link gridOrderFromPositions}, but only once it is no longer a
 * guess — `undefined` otherwise, so the run packs fresh.
 *
 * THE TRIAL PACK IS THE POINT. Boxes cannot say which order produced them, but
 * they can refute one: pack the plan with the candidate order and compare the
 * cells against the cells that were cached. If they match, the candidate is an
 * order that draws exactly this layout, which is all `packGrid` needs it to be.
 * If they do not, seeding with it re-flows containers that never changed — that
 * is how a cache hit came to move 103 of 114 boxes on an UNCHANGED estate — and
 * an unseeded pack, being deterministic, moves strictly less. The check costs
 * one extra pack (no routing) and only on this path.
 */
export const gridOrderFromCachedPositions = (
  positions: PositionMap,
  plan: LayoutPlan,
  cellSize: number = CELL_SIZE,
): GridOrder | undefined => {
  const guess = gridOrderFromPositions(positions, plan, cellSize);
  if (guess.cells === undefined || guess.cells.size === 0) return undefined;
  return reproduces(packGrid(plan, { previous: guess }).cells, guess.cells) ? guess : undefined;
};

/**
 * Best-effort {@link GridOrder} for a host that stored positions and nothing
 * else. NOT a faithful round trip — and it used to claim it was.
 *
 * Two things are wrong with recovering a packing from boxes, and only one of
 * them is fixable:
 *
 *  - FRAME, fixed here. `toPositionMap` emits PARENT-RELATIVE boxes while
 *    `packGrid` works in absolute lattice cells, so dividing a stored box by
 *    `cellSize` answered a child's offset inside its container, not its cell.
 *    Every nested node came back in the wrong place, which made the seeded run
 *    measurably worse than no seed at all. The parent chain is walked here so
 *    the cells are the packer's own again.
 *  - ORDER, not fixable. The packer orders a container's children by edge
 *    affinity and lays zone blocks out side by side; what boxes can be read
 *    back is READING order, which coincides with the packing order only when a
 *    container has one zone and uniform shelves. No arrangement of rectangles
 *    determines the sequence that produced it.
 *
 * So this is the degraded path, and it stays degraded on purpose: the order it
 * returns is a guess that the packer's churn rule will partly override. The
 * faithful route is {@link SerializedGridOrder} through the cache — see the
 * header of `./cache.ts` for why that is the shape the cache carries.
 */
export const gridOrderFromPositions = (positions: PositionMap, plan: LayoutPlan, cellSize: number = CELL_SIZE): GridOrder => {
  const known = new Set(plan.nodes.map((node) => node.id));
  const parentOf = new Map(plan.nodes.map((node) => [node.id, node.parentId]));
  const order = new Map<string, string[]>();
  const cells = new Map<string, CellRect>();

  const origins = new Map<string, { readonly x: number; readonly y: number }>();
  const visiting = new Set<string>();
  /**
   * Absolute origin of a stored box. `toPositionMap` subtracted a parent's box
   * only when that parent was itself drawn, so only a parent WITH a stored box
   * is added back here - otherwise a top-level node would be shifted by a
   * container that never contributed an offset.
   */
  const originOf = (id: string): { readonly x: number; readonly y: number } => {
    const memo = origins.get(id);
    if (memo !== undefined) return memo;
    const at = positions[id];
    if (at === undefined) return { x: 0, y: 0 };
    const parentId = parentOf.get(id) ?? null;
    // A cached map is host data: a containment cycle in it must not recurse
    // forever, so a parent already on the stack contributes nothing.
    const nested = parentId !== null && positions[parentId] !== undefined && !visiting.has(parentId);
    visiting.add(id);
    const base = nested ? originOf(parentId) : { x: 0, y: 0 };
    visiting.delete(id);
    const out = { x: base.x + at.x, y: base.y + at.y };
    origins.set(id, out);
    return out;
  };

  for (const node of plan.nodes) {
    const at = positions[node.id];
    if (at === undefined) continue;
    const origin = originOf(node.id);
    cells.set(node.id, {
      x: Math.round(origin.x / cellSize),
      y: Math.round(origin.y / cellSize),
      w: Math.round(at.width / cellSize),
      h: Math.round(at.height / cellSize),
    });
    // Same parent rule as `packGrid`: a parent outside the plan is the root.
    const parent = node.parentId !== null && known.has(node.parentId) ? node.parentId : GRID_ROOT_ID;
    const siblings = order.get(parent);
    if (siblings === undefined) order.set(parent, [node.id]);
    else siblings.push(node.id);
  }

  const at = (id: string): CellRect => cells.get(id) ?? { x: 0, y: 0, w: 1, h: 1 };
  for (const siblings of order.values()) {
    // Reading order, ties broken by id so the result never depends on plan order.
    siblings.sort((a, b) => at(a).y - at(b).y || at(a).x - at(b).x || a.localeCompare(b));
  }

  return { order, cells };
};
