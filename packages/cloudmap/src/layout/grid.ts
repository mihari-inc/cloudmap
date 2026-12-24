// SPDX-License-Identifier: MIT

/**
 * The floor plan of isometric mode: cloudmap's own deterministic shelf/skyline
 * packer over integer cells.
 *
 * WHY A GRID AT ALL. An isometric drawing is a picture of a FLOOR PLAN. Boxes
 * occupy whole cells of a lattice, containers are rectangles of cells, and the
 * projection (`../render/iso/`) is a pure coordinate transform applied to that
 * lattice afterwards - `sx = (X - Y) * 0.7071 * T`, `sy = (X + Y) * 0.4082 * T - Z * 0.8165 * T`
 * (05-TECH-DOC.md section 4.1). ELK's force/layered output is not a floor plan: it
 * is continuous coordinates with no cell notion, so nothing downstream could tell
 * which tile a box sits on, which tiles a connector crosses, or where a wall begins.
 *
 * WHY ELK IS NOT USED HERE AT ALL, measured rather than assumed:
 *
 * - `elk.interactive` only asks an algorithm to "modify the current layout as
 *   little as possible" - seeded positions are HINTS, never fixed - so handing a
 *   packed grid back to ELK moves it;
 * - ELK Layered has no route-only mode over fixed coordinates, and the one
 *   fixed-position router in the ELK catalogue (Libavoid) is not part of elkjs.
 *
 * There is therefore no way to ask ELK to route edges across a grid it did not
 * place (05-TECH-DOC.md section 5.2 item 3). Isometric mode uses ELK for nothing:
 * this module places the cells, `./grid-router.ts` routes the connectors, and ELK
 * stays strictly the 2D layered engine.
 *
 * WHAT THE PACKER PROMISES, in the order the properties matter:
 *
 * 1. STABILITY IS THE POINT. A map that reshuffles on every scan is unreadable.
 *    When less than {@link REORDER_THRESHOLD} of a container changed, the previous
 *    order AND the previous shelf width are reused, so a survivor keeps its exact
 *    slot and only newcomers move. Past that threshold the container may re-flow.
 * 2. DETERMINISM. Same plan in, byte-identical placement out: children are ordered
 *    by `(kind, name, id)` ({@link compareNodes}) walked in an adjacency-aware
 *    pre-order, and every tie below that is broken by id.
 * 3. PURITY. The plan is read, never written; every returned structure is new.
 *
 * `potpack` 2.1.0 (ISC) may help at the leaf level and nowhere else - see
 * {@link LeafPacker}. Its whole API is `potpack(boxes) -> { w, h, fill }`: it
 * re-sorts its input by height and targets a square, and exposes no aspect,
 * padding, ordering or per-zone parameter. Its result is accepted only when it
 * preserves the shelf order, because a third-party packer that reorders would
 * destroy property 1.
 */
import { categoryOf } from '../model/kinds.js';
import type { KnownCategory } from '../model/kinds.js';
import { compareNodes } from './group.js';
import type { LayoutPlan, PlanEdge, PlanNode } from './types.js';

/** Width and height in whole cells. */
export interface CellSize {
  readonly w: number;
  readonly h: number;
}

/** A cell of the integer lattice. */
export interface CellPoint {
  readonly x: number;
  readonly y: number;
}

/** An axis-aligned rectangle of cells; `x`/`y` are absolute lattice coordinates. */
export interface CellRect extends CellPoint, CellSize {}

/** One zone sub-rectangle inside a container, so its band is contiguous by construction. */
export interface ZoneRect {
  readonly containerId: string;
  readonly zone: string;
  readonly cell: CellRect;
}

/**
 * An optional leaf-level helper. It receives the leaf boxes of ONE container in
 * packing order, already padded by the cell gap, and answers their cell origins in
 * the same order (or `undefined` to decline). {@link packGrid} accepts the answer
 * only when it overlaps nothing, stays on the lattice and reads back in the same
 * order as the shelf result; otherwise the shelf result stands.
 */
export type LeafPacker = (boxes: readonly CellSize[]) => readonly CellPoint[] | undefined;

/** What a previous run remembered: the child order of every container, its hash and its box. */
export interface GridOrder {
  readonly order: ReadonlyMap<string, readonly string[]>;
  readonly hashes?: ReadonlyMap<string, string>;
  /** Cell rectangles of the previous run; their widths are what keeps a survivor in its slot. */
  readonly cells?: ReadonlyMap<string, CellRect>;
}

/** A packed floor plan. Feed it back as {@link GridOptions.previous} on the next scan. */
export interface GridLayout extends GridOrder {
  readonly cells: ReadonlyMap<string, CellRect>;
  readonly order: ReadonlyMap<string, readonly string[]>;
  readonly hashes: ReadonlyMap<string, string>;
  readonly zones: readonly ZoneRect[];
  readonly width: number;
  readonly height: number;
}

/** Everything the packer lets a caller decide. */
export interface GridOptions {
  /** The previous layout of the same estate and view; drives the stability rule. */
  readonly previous?: GridOrder;
  /** Target width/height ratio of every container (default {@link DEFAULT_ASPECT}). */
  readonly aspect?: number;
  /** Cells of space between two boxes, and inside a container border (default {@link CELL_GAP}). */
  readonly padding?: number;
  /** At or above this share of changed children a container may re-flow (default {@link REORDER_THRESHOLD}). */
  readonly reorderThreshold?: number;
  /** Optional leaf-level helper: `potpack` through {@link loadPotpackLeafPacker}, or anything else. */
  readonly leafPacker?: LeafPacker;
}

/** Landscape screens read a container shaped like this. */
export const DEFAULT_ASPECT = 1.4;

/** One cell of padding: between two boxes, and between a box and its container border. */
export const CELL_GAP = 1;

/** Less than 20 % of a container changed => the remembered order and width stand. */
export const REORDER_THRESHOLD = 0.2;

/** Container key of the top level, so roots are packed by the same code as everything else. */
export const GRID_ROOT_ID = '#grid';

/** Widths tried before a container is committed to one. */
const CANDIDATE_WIDTHS = 12;

/** A block cell never grows past this, however many resources it stands for. */
const MAX_BLOCK: CellSize = Object.freeze({ w: 6, h: 4 });

/** What a cluster with nothing behind it is drawn as. */
const DEFAULT_BLOCK_COUNT = 4;

/**
 * Footprint by CATEGORY, not by kind. The registry is what classifies a
 * provider-native type (`../registry/index.ts` resolves `type -> kind + category`,
 * and re-exports `categoryOf` for the kinds it does not list), so the packer asks
 * that same function instead of keeping a second list of kinds that would drift
 * away from it the first time a kind is added.
 */
const CATEGORY_CELLS: Readonly<Record<KnownCategory, CellSize>> = Object.freeze({
  compute: { w: 1, h: 1 },
  storage: { w: 1, h: 1 },
  networking: { w: 2, h: 1 },
  database: { w: 2, h: 1 },
  messaging: { w: 2, h: 1 },
  security: { w: 1, h: 1 },
  access_control: { w: 1, h: 1 },
  dns: { w: 1, h: 1 },
  management: { w: 1, h: 1 },
  monitoring: { w: 1, h: 1 },
  devops: { w: 1, h: 1 },
  ai: { w: 1, h: 1 },
  unknown: { w: 1, h: 1 },
});

/** Kinds drawn as an `n x m` block when they have no children of their own. */
const BLOCK_KINDS: ReadonlySet<string> = Object.freeze(new Set(['container_cluster', 'instance_group', 'node_pool']));

/** An `n x m` block whose area tracks what it stands for, capped so one cluster cannot own the map. */
const blockSize = (count: number, aspect: number): CellSize => {
  const safe = Math.max(1, count);
  const h = Math.min(MAX_BLOCK.h, Math.max(1, Math.round(Math.sqrt(safe / aspect))));
  return { w: Math.min(MAX_BLOCK.w, Math.max(2, Math.ceil(safe / h))), h };
};

/**
 * Cell footprint of one box: `instance` 1x1, `database` / `load_balancer` 2x1, a
 * cluster or a summary tile `n x m`. Containers are not sized here - they are sized
 * by what they hold.
 */
export const cellSizeOf = (node: PlanNode, aspect: number = DEFAULT_ASPECT): CellSize => {
  if (node.summary !== undefined) return blockSize(node.summary.count, aspect);
  if (BLOCK_KINDS.has(node.kind)) return blockSize(DEFAULT_BLOCK_COUNT, aspect);
  return CATEGORY_CELLS[categoryOf(node.kind)] ?? CATEGORY_CELLS.unknown;
};

/** FNV-1a over the ordered `(id, w, h)` triples: cheap "did this container change at all". */
export const containerHash = (items: readonly (CellSize & { readonly id: string })[]): string => {
  let hash = 0x811c9dc5;
  for (const item of items) {
    for (const char of `${item.id}:${item.w}x${item.h};`) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return hash.toString(16).padStart(8, '0');
};

/**
 * Share of a container that moved: the symmetric difference over the larger side.
 * A hash cannot differ "by 20 %" - this is the measure the threshold of
 * 05-TECH-DOC.md section 5.2 item 3 actually names.
 */
export const containerChurn = (previous: readonly string[] | undefined, current: readonly string[]): number => {
  if (previous === undefined) return current.length === 0 ? 0 : 1;
  const before = new Set(previous);
  const after = new Set(current);
  const size = Math.max(before.size, after.size);
  if (size === 0) return 0;
  const gone = [...before].filter((id) => !after.has(id)).length;
  const added = [...after].filter((id) => !before.has(id)).length;
  return (gone + added) / size;
};

/** One box handed to the shelf: an id and its footprint. */
interface SizedItem extends CellSize {
  readonly id: string;
}

/** A placed box, in coordinates relative to the content origin of its container. */
interface Placed {
  readonly id: string;
  readonly cell: CellRect;
}

/** What one packing pass produced. */
interface Block {
  readonly placed: readonly Placed[];
  readonly w: number;
  readonly h: number;
}

const EMPTY_BLOCK: Block = Object.freeze({ placed: [], w: 0, h: 0 });

const extentOf = (placed: readonly Placed[]): CellSize =>
  placed.reduce<CellSize>((acc, p) => ({ w: Math.max(acc.w, p.cell.x + p.cell.w), h: Math.max(acc.h, p.cell.y + p.cell.h) }), { w: 0, h: 0 });

/**
 * One shelf pass at a fixed width. Boxes are laid left to right in the order given
 * - that order IS the stability guarantee - and each one drops onto the skyline
 * under its own span, which tightens a ragged row and can never overlap: a box sits
 * at the highest skyline it spans, and the skyline over that span only grows.
 */
const shelfPack = (items: readonly SizedItem[], width: number, gap: number): Block => {
  const skyline: number[] = [];
  const placed: Placed[] = [];
  let cursor = 0;
  for (const item of items) {
    if (cursor > 0 && cursor + item.w > width) cursor = 0;
    let y = 0;
    for (let i = cursor; i < cursor + item.w; i += 1) y = Math.max(y, skyline[i] ?? 0);
    placed.push({ id: item.id, cell: { x: cursor, y, w: item.w, h: item.h } });
    for (let i = cursor; i < cursor + item.w; i += 1) skyline[i] = y + item.h + gap;
    cursor += item.w + gap;
  }
  const extent = extentOf(placed);
  return { placed, w: extent.w, h: extent.h };
};

const widestOf = (items: readonly SizedItem[]): number => items.reduce((acc, item) => Math.max(acc, item.w), 1);

/** How far a block is from the target shape; smaller is better. */
const aspectError = (block: Block, aspect: number): number => Math.abs(block.w / Math.max(1, block.h) - aspect);

/** Ties are decided on area, then on the narrower box, so the choice never depends on iteration order. */
const better = (block: Block, best: Block, aspect: number): boolean => {
  const delta = aspectError(block, aspect) - aspectError(best, aspect);
  if (delta < -1e-9) return true;
  if (delta > 1e-9) return false;
  return block.w * block.h < best.w * best.h;
};

/**
 * Tries a handful of widths around the ideal one and keeps the best shape. A single
 * `sqrt(area * aspect)` guess is off by a whole column often enough to matter: with
 * eight unit cells it picks four columns (aspect 2.33) where three columns give 1.0.
 */
const bestShelf = (items: readonly SizedItem[], aspect: number, gap: number, fixedWidth?: number): Block => {
  if (items.length === 0) return EMPTY_BLOCK;
  const widest = widestOf(items);
  if (fixedWidth !== undefined) return shelfPack(items, Math.max(fixedWidth, widest), gap);
  const area = items.reduce((acc, item) => acc + (item.w + gap) * (item.h + gap), 0);
  const ideal = Math.max(widest, Math.round(Math.sqrt(area * aspect)));
  const step = Math.max(1, Math.round(ideal / CANDIDATE_WIDTHS));
  const widths = new Set<number>([widest, ideal]);
  for (let i = 1; i <= CANDIDATE_WIDTHS; i += 1) {
    widths.add(Math.max(widest, ideal - i * step));
    widths.add(ideal + i * step);
  }
  return [...widths]
    .sort((a, b) => a - b)
    .map((width) => shelfPack(items, width, gap))
    .reduce((best, block) => (better(block, best, aspect) ? block : best));
};

const overlap = (a: CellRect, b: CellRect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Reading order of a placement: top row first, then left to right, ties by id. */
const readingOrder = (placed: readonly Placed[]): readonly string[] =>
  [...placed].sort((a, b) => a.cell.y - b.cell.y || a.cell.x - b.cell.x || a.id.localeCompare(b.id)).map((p) => p.id);

/**
 * Runs the optional leaf packer and accepts its answer ONLY when it lands on the
 * lattice, overlaps nothing, preserves the shelf order and wastes no more room than
 * the shelf. Anything else is discarded: a reordered leaf level is exactly the
 * reshuffle the stability guarantee forbids.
 */
const tryLeafPacker = (items: readonly SizedItem[], shelf: Block, packer: LeafPacker, gap: number): Block | undefined => {
  if (items.length < 2) return undefined;
  const positions = packer(items.map((item) => ({ w: item.w + gap, h: item.h + gap })));
  if (positions === undefined || positions.length !== items.length) return undefined;
  const placed = items.map((item, i) => {
    const point = positions[i] ?? { x: 0, y: 0 };
    return { id: item.id, cell: { x: point.x, y: point.y, w: item.w, h: item.h } };
  });
  const onLattice = placed.every((p) => Number.isInteger(p.cell.x) && Number.isInteger(p.cell.y) && p.cell.x >= 0 && p.cell.y >= 0);
  if (!onLattice) return undefined;
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      if (overlap((placed[i] as Placed).cell, (placed[j] as Placed).cell)) return undefined;
    }
  }
  if (readingOrder(placed).join(' ') !== items.map((item) => item.id).join(' ')) return undefined;
  const extent = extentOf(placed);
  return extent.w * extent.h <= shelf.w * shelf.h ? { placed, w: extent.w, h: extent.h } : undefined;
};

/**
 * Loads `potpack` and wraps it immutably: it mutates AND re-sorts the array it is
 * given, so the caller's boxes are copied into carriers that remember their index,
 * and the answer is read back through that index rather than through the array
 * position potpack left them in. The 1/aspect pre-scale on X (undone afterwards) is
 * the only way to bend a packer that targets a square towards the target shape - it
 * has no aspect parameter (05-TECH-DOC.md section 5.2 item 3).
 */
export const loadPotpackLeafPacker = async (aspect: number = DEFAULT_ASPECT): Promise<LeafPacker | undefined> => {
  interface Carrier {
    w: number;
    h: number;
    x?: number;
    y?: number;
    readonly index: number;
  }
  try {
    const module: unknown = await import('potpack');
    const candidate = (module as { default?: unknown }).default;
    if (typeof candidate !== 'function') return undefined;
    const pack = candidate as (boxes: Carrier[]) => { w: number; h: number; fill: number };
    return (boxes) => {
      const carriers: Carrier[] = boxes.map((box, index) => ({ w: box.w / aspect, h: box.h, index }));
      pack(carriers);
      const points: CellPoint[] = boxes.map(() => ({ x: 0, y: 0 }));
      for (const carrier of carriers) points[carrier.index] = { x: Math.round((carrier.x ?? 0) * aspect), y: Math.round(carrier.y ?? 0) };
      return points;
    };
  } catch {
    return undefined;
  }
};

/** Sibling adjacency, both directions, restricted to one container. */
const siblingNeighbours = (ordered: readonly PlanNode[], edges: readonly PlanEdge[]): ReadonlyMap<string, readonly string[]> => {
  const rank = new Map(ordered.map((node, i) => [node.id, i]));
  const neighbours = new Map<string, Set<string>>(ordered.map((node) => [node.id, new Set<string>()]));
  for (const edge of edges) {
    if (edge.from === edge.to || !rank.has(edge.from) || !rank.has(edge.to)) continue;
    neighbours.get(edge.from)?.add(edge.to);
    neighbours.get(edge.to)?.add(edge.from);
  }
  return new Map([...neighbours].map(([id, set]) => [id, [...set].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0))]));
};

/**
 * Model order `(kind, name, id)` walked in an adjacency-aware pre-order: a BFS from
 * the most connected sibling, its neighbours visited in model order, then the next
 * unvisited sibling in model order. Cells that talk to each other come out next to
 * each other, which is what keeps the router's corridors short.
 */
const adjacencyOrder = (siblings: readonly PlanNode[], edges: readonly PlanEdge[]): readonly string[] => {
  const ordered = [...siblings].sort(compareNodes);
  const neighbours = siblingNeighbours(ordered, edges);
  const rank = new Map(ordered.map((node, i) => [node.id, i]));
  const degree = (id: string): number => neighbours.get(id)?.length ?? 0;
  const roots = [...ordered].sort((a, b) => degree(b.id) - degree(a.id) || (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of roots) {
    if (seen.has(root.id)) continue;
    seen.add(root.id);
    const queue: string[] = [root.id];
    while (queue.length > 0) {
      const id = queue.shift() as string;
      out.push(id);
      for (const next of neighbours.get(id) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return out;
};

/** The order a container is packed in, and whether it came from the previous run. */
interface OrderChoice {
  readonly ids: readonly string[];
  readonly reused: boolean;
}

const orderChildren = (
  containerId: string,
  siblings: readonly PlanNode[],
  edges: readonly PlanEdge[],
  previous: GridOrder | undefined,
  threshold: number,
): OrderChoice => {
  const fresh = adjacencyOrder(siblings, edges);
  const remembered = previous?.order.get(containerId);
  if (remembered === undefined || containerChurn(remembered, fresh) >= threshold) return { ids: fresh, reused: false };
  const present = new Set(fresh);
  const kept = remembered.filter((id) => present.has(id));
  const keptSet = new Set(kept);
  return { ids: [...kept, ...fresh.filter((id) => !keptSet.has(id))], reused: true };
};

/** Children bucketed by zone: unzoned first, then zones by name - the order the bands are drawn in. */
const zoneBuckets = (ids: readonly string[], byId: ReadonlyMap<string, PlanNode>): readonly (readonly [string, readonly string[]])[] => {
  const buckets = new Map<string, string[]>();
  for (const id of ids) {
    const zone = byId.get(id)?.zone ?? '';
    const bucket = buckets.get(zone);
    if (bucket === undefined) buckets.set(zone, [id]);
    else bucket.push(id);
  }
  return [...buckets].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
};

const shiftPlaced = (placed: readonly Placed[], dx: number, dy: number): readonly Placed[] =>
  placed.map((p) => ({ id: p.id, cell: { x: p.cell.x + dx, y: p.cell.y + dy, w: p.cell.w, h: p.cell.h } }));

/** What one container's content came out as. */
interface Content {
  readonly block: Block;
  readonly zones: readonly { readonly zone: string; readonly cell: CellRect }[];
}

/** Packs one container: one shelf, or one shelf per zone laid side by side in zone order. */
const packContent = (
  ids: readonly string[],
  byId: ReadonlyMap<string, PlanNode>,
  sizeOf: (id: string) => CellSize,
  isLeaf: (id: string) => boolean,
  aspect: number,
  gap: number,
  fixedWidth: number | undefined,
  leafPacker: LeafPacker | undefined,
): Content => {
  const pack = (members: readonly string[], width: number | undefined): Block => {
    const items = members.map((id) => ({ id, ...sizeOf(id) }));
    const shelf = bestShelf(items, aspect, gap, width);
    if (leafPacker === undefined || !members.every(isLeaf)) return shelf;
    return tryLeafPacker(items, shelf, leafPacker, gap) ?? shelf;
  };
  const buckets = zoneBuckets(ids, byId);
  if (!buckets.some(([zone]) => zone !== '')) return { block: pack(ids, fixedWidth), zones: [] };
  // Every zone gets its own sub-rectangle and they are laid side by side in zone
  // order, so a band is contiguous by construction (05-TECH-DOC.md section 4.2)
  // instead of being reconstructed from wherever the cells happened to land. A
  // zoned container sizes each zone on its own, so the remembered width does not
  // apply to it - the zone widths are what the shape is made of.
  const zones: { readonly zone: string; readonly cell: CellRect }[] = [];
  const placed: Placed[] = [];
  let x = 0;
  for (const [zone, members] of buckets) {
    const block = pack(members, undefined);
    placed.push(...shiftPlaced(block.placed, x, 0));
    if (zone !== '') zones.push({ zone, cell: { x, y: 0, w: block.w, h: block.h } });
    x += block.w + gap;
  }
  const extent = extentOf(placed);
  return { block: { placed, w: extent.w, h: extent.h }, zones };
};

/** Depth of a node in the containment tree; a cycle is cut at the first repeat. */
const depthOf = (id: string, parentOf: ReadonlyMap<string, string>): number => {
  const seen = new Set<string>([id]);
  let depth = 0;
  let cursor = parentOf.get(id);
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    depth += 1;
    cursor = parentOf.get(cursor);
  }
  return depth;
};

/**
 * Packs a plan into a floor plan of integer cells, bottom-up: leaves fill their
 * subnet, subnets fill their zone, zones fill the VPC, VPCs fill the region, and so
 * on up to the account. Nothing in `plan` is written - the packer is a pure
 * function of it and of {@link GridOptions.previous}.
 */
export const packGrid = (plan: LayoutPlan, options: GridOptions = {}): GridLayout => {
  const aspect = options.aspect ?? DEFAULT_ASPECT;
  const gap = options.padding ?? CELL_GAP;
  const threshold = options.reorderThreshold ?? REORDER_THRESHOLD;
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, PlanNode[]>([[GRID_ROOT_ID, []]]);
  for (const node of plan.nodes) {
    const parent = node.parentId !== null && byId.has(node.parentId) ? node.parentId : GRID_ROOT_ID;
    if (parent !== GRID_ROOT_ID) parentOf.set(node.id, parent);
    const siblings = childrenOf.get(parent);
    if (siblings === undefined) childrenOf.set(parent, [node]);
    else siblings.push(node);
  }

  const size = new Map<string, CellSize>();
  const blocks = new Map<string, Block>();
  const order = new Map<string, readonly string[]>();
  const hashes = new Map<string, string>();
  const zonesOf = new Map<string, readonly { readonly zone: string; readonly cell: CellRect }[]>();
  const isLeaf = (id: string): boolean => !childrenOf.has(id);
  const sizeOf = (id: string): CellSize => {
    const known = size.get(id);
    if (known !== undefined) return known;
    const node = byId.get(id);
    return node === undefined ? { w: 1, h: 1 } : cellSizeOf(node, aspect);
  };

  // Deepest container first, the top level always last: a container can only be
  // sized once everything it holds has been.
  const containers = [
    ...[...childrenOf.keys()].filter((id) => id !== GRID_ROOT_ID).sort((a, b) => depthOf(b, parentOf) - depthOf(a, parentOf) || a.localeCompare(b)),
    GRID_ROOT_ID,
  ];
  for (const containerId of containers) {
    const siblings = childrenOf.get(containerId) ?? [];
    const choice = orderChildren(containerId, siblings, plan.edges, options.previous, threshold);
    const items = choice.ids.map((id) => ({ id, ...sizeOf(id) }));
    // A reused order keeps the remembered width too: a container that only gained a
    // tile must not re-flow, or every survivor moves and the map reshuffles anyway.
    const previousCell = choice.reused ? options.previous?.cells?.get(containerId) : undefined;
    const fixedWidth = previousCell === undefined ? undefined : Math.max(1, previousCell.w - 2 * gap);
    const content = packContent(choice.ids, byId, sizeOf, isLeaf, aspect, gap, fixedWidth, options.leafPacker);
    const pad = containerId === GRID_ROOT_ID ? 0 : gap;
    blocks.set(containerId, content.block);
    zonesOf.set(containerId, content.zones);
    order.set(containerId, Object.freeze(choice.ids));
    hashes.set(containerId, containerHash(items));
    if (containerId !== GRID_ROOT_ID) size.set(containerId, { w: content.block.w + 2 * pad, h: content.block.h + 2 * pad });
  }

  // Top-down once: a container's absolute origin plus its padding is where its content starts.
  const cells = new Map<string, CellRect>();
  const zones: ZoneRect[] = [];
  const queue: { readonly id: string; readonly x: number; readonly y: number }[] = [{ id: GRID_ROOT_ID, x: 0, y: 0 }];
  while (queue.length > 0) {
    const current = queue.shift() as { readonly id: string; readonly x: number; readonly y: number };
    const pad = current.id === GRID_ROOT_ID ? 0 : gap;
    const originX = current.x + pad;
    const originY = current.y + pad;
    for (const zone of zonesOf.get(current.id) ?? []) {
      zones.push({
        containerId: current.id,
        zone: zone.zone,
        cell: { x: originX + zone.cell.x, y: originY + zone.cell.y, w: zone.cell.w, h: zone.cell.h },
      });
    }
    for (const placed of blocks.get(current.id)?.placed ?? []) {
      const cell = { x: originX + placed.cell.x, y: originY + placed.cell.y, w: placed.cell.w, h: placed.cell.h };
      cells.set(placed.id, Object.freeze(cell));
      if (childrenOf.has(placed.id)) queue.push({ id: placed.id, x: cell.x, y: cell.y });
    }
  }

  const root = blocks.get(GRID_ROOT_ID) ?? EMPTY_BLOCK;
  return Object.freeze({ cells, order, hashes, zones: Object.freeze(zones), width: root.w, height: root.h });
};
