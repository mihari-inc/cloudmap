// SPDX-License-Identifier: MIT

/**
 * The zero-EPL fallback engine, selected by `CLOUDMAP_LAYOUT_ENGINE=dagre` or
 * `{ engine: 'dagre' }`. It exists so a downstream user who objects to elkjs's
 * EPL-2.0 licence still gets a diagram, and it is deliberately simpler:
 *
 * - one `@dagrejs/dagre` run per container, bottom-up, each laid-out container
 *   reused as a fixed-size box by its parent;
 * - inside a container whose children carry availability zones, one run per zone,
 *   the zone blocks placed side by side in zone order - which is what keeps the
 *   bands contiguous without any partition support;
 * - the root containers packed with `potpack` (wrapped immutably: the boxes handed
 *   to it are copies, and new objects come back out).
 *
 * dagre has no orthogonal routing and no cross-container edges, so those edges
 * come out of the pipeline as straight connectors. Both `@dagrejs/dagre` and
 * `potpack` are optional at runtime: a missing one raises
 * `E_LAYOUT_ENGINE_MISSING` rather than crashing the import.
 */
import { CloudmapError } from '../errors.js';
import type { Rect } from '../render/scene.js';
import { DEFAULT_LEAF_SIZE, PADDING } from './elk-options.js';
import type { Geometry, Point } from './geometry.js';
import { mergeGeometry, offsetGeometry } from './geometry.js';
import { childrenOf, containersBottomUp } from './passes.js';
import { E_LAYOUT_ENGINE_MISSING } from './types.js';
import type { LayoutOptions, LayoutPlan, PlanEdge, PlanNode } from './types.js';

/** Spacing constants; the dagre defaults are too tight for boxed cloud diagrams. */
const NODE_SEP = 24;
const RANK_SEP = 40;
const ZONE_GAP = 32;

interface DagreNode {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DagreEdgeResult {
  points?: readonly { x: number; y: number }[];
}

interface DagreGraph {
  setGraph(config: Record<string, unknown>): void;
  setDefaultEdgeLabel(fn: () => Record<string, unknown>): void;
  setNode(id: string, value: Record<string, unknown>): void;
  setEdge(from: string, to: string, value?: Record<string, unknown>, name?: string): void;
  node(id: string): DagreNode | undefined;
  edge(from: string, to: string, name?: string): DagreEdgeResult | undefined;
}

interface DagreModule {
  graphlib: { Graph: new (options?: Record<string, unknown>) => DagreGraph };
  layout(graph: DagreGraph): void;
}

/** Loads `@dagrejs/dagre`, or throws `E_LAYOUT_ENGINE_MISSING`. */
export const loadDagre = async (): Promise<DagreModule> => {
  try {
    // `@vite-ignore`: an optionalDependency must not be statically analysed by a
    // bundler. Without it Vite fails the whole transform of any app that imports
    // `./layout`, instead of letting this try/catch degrade at runtime.
    const module: unknown = await import(/* @vite-ignore */ '@dagrejs/dagre');
    const candidate = (module as { default?: unknown }).default ?? module;
    const typed = candidate as Partial<DagreModule>;
    if (typeof typed.layout !== 'function' || typed.graphlib === undefined) throw new Error('unexpected dagre module shape');
    return typed as DagreModule;
  } catch (cause) {
    throw new CloudmapError(E_LAYOUT_ENGINE_MISSING, 'The dagre layout engine is not installed (npm i @dagrejs/dagre).', { cause });
  }
};

type Packer = (boxes: { w: number; h: number; x?: number; y?: number }[]) => { w: number; h: number };

/** Loads `potpack`; returns `undefined` when it is absent, and the caller stacks instead. */
const loadPotpack = async (): Promise<Packer | undefined> => {
  try {
    const module: unknown = await import('potpack');
    const candidate = (module as { default?: unknown }).default;
    return typeof candidate === 'function' ? (candidate as Packer) : undefined;
  } catch {
    return undefined;
  }
};

interface Block {
  readonly rects: ReadonlyMap<string, Rect>;
  readonly routes: ReadonlyMap<string, readonly Point[]>;
  readonly width: number;
  readonly height: number;
}

const EMPTY_BLOCK: Block = { rects: new Map(), routes: new Map(), width: 0, height: 0 };

/** One dagre run over a flat set of boxes. Coordinates come back top-left based. */
const runDagre = (
  dagre: DagreModule,
  nodes: readonly PlanNode[],
  edges: readonly PlanEdge[],
  sizeOf: (node: PlanNode) => { readonly width: number; readonly height: number },
): Block => {
  if (nodes.length === 0) return EMPTY_BLOCK;
  const graph = new dagre.graphlib.Graph({ multigraph: true, compound: false });
  graph.setGraph({ rankdir: 'LR', ranker: 'network-simplex', nodesep: NODE_SEP, ranksep: RANK_SEP, marginx: 0, marginy: 0 });
  graph.setDefaultEdgeLabel(() => ({}));
  const ids = new Set(nodes.map((n) => n.id));
  for (const node of [...nodes].sort((a, b) => a.id.localeCompare(b.id))) graph.setNode(node.id, { ...sizeOf(node) });
  const kept = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  for (const edge of [...kept].sort((a, b) => a.id.localeCompare(b.id))) graph.setEdge(edge.from, edge.to, {}, edge.id);
  dagre.layout(graph);

  const rects = new Map<string, Rect>();
  for (const node of nodes) {
    const laid = graph.node(node.id);
    const size = sizeOf(node);
    if (laid === undefined) continue;
    rects.set(node.id, { x: laid.x - laid.width / 2, y: laid.y - laid.height / 2, w: size.width, h: size.height });
  }
  const routes = new Map<string, readonly Point[]>();
  for (const edge of kept) {
    const points = graph.edge(edge.from, edge.to, edge.id)?.points ?? [];
    if (points.length >= 2) routes.set(edge.id, points.map((p) => [p.x, p.y] as Point));
  }
  const width = Math.max(0, ...[...rects.values()].map((r) => r.x + r.w));
  const height = Math.max(0, ...[...rects.values()].map((r) => r.y + r.h));
  return { rects, routes, width, height };
};

const shift = (block: Block, dx: number, dy: number): Block => {
  const moved = offsetGeometry({ rects: block.rects, routes: block.routes }, dx, dy);
  return { rects: moved.rects, routes: moved.routes, width: block.width + dx, height: block.height + dy };
};

const mergeBlocks = (blocks: readonly Block[]): Block => ({
  rects: new Map(blocks.flatMap((b) => [...b.rects])),
  routes: new Map(blocks.flatMap((b) => [...b.routes])),
  width: Math.max(0, ...blocks.map((b) => b.width)),
  height: Math.max(0, ...blocks.map((b) => b.height)),
});

/** Lays one container's children out, one dagre run per zone so bands stay contiguous. */
const layoutChildren = (
  dagre: DagreModule,
  children: readonly PlanNode[],
  edges: readonly PlanEdge[],
  sizeOf: (node: PlanNode) => { readonly width: number; readonly height: number },
): Block => {
  const zones = [...new Set(children.flatMap((c) => (c.zone === undefined ? [] : [c.zone])))].sort();
  if (zones.length === 0) return runDagre(dagre, children, edges, sizeOf);
  const zoned = zones.map((zone) => runDagre(dagre, children.filter((c) => c.zone === zone), edges, sizeOf));
  const unzoned = runDagre(dagre, children.filter((c) => c.zone === undefined), edges, sizeOf);
  const placed = [...zoned, unzoned].reduce<{ blocks: Block[]; x: number }>(
    (acc, block) => (block.rects.size === 0 ? acc : { blocks: [...acc.blocks, shift(block, acc.x, 0)], x: acc.x + block.width + ZONE_GAP }),
    { blocks: [], x: 0 },
  );
  return mergeBlocks(placed.blocks);
};

const paddedSize = (block: Block): { readonly width: number; readonly height: number } => ({
  width: block.width + PADDING.left + PADDING.right,
  height: block.height + PADDING.top + PADDING.bottom,
});

/** Places the root boxes: `potpack` when available, a simple row otherwise. */
const packRoots = async (roots: readonly PlanNode[], sizes: ReadonlyMap<string, { width: number; height: number }>): Promise<ReadonlyMap<string, Point>> => {
  const pack = await loadPotpack();
  const boxes = [...roots]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((root) => ({ id: root.id, ...(sizes.get(root.id) ?? DEFAULT_LEAF_SIZE) }));
  if (pack === undefined) {
    return new Map(
      boxes.reduce<{ out: (readonly [string, Point])[]; x: number }>(
        (acc, box) => ({ out: [...acc.out, [box.id, [acc.x, 0] as Point] as const], x: acc.x + box.width + ZONE_GAP }),
        { out: [], x: 0 },
      ).out,
    );
  }
  const cells: { w: number; h: number; x?: number; y?: number }[] = boxes.map((box) => ({ w: box.width + ZONE_GAP, h: box.height + ZONE_GAP }));
  pack(cells);
  return new Map(boxes.map((box, index) => [box.id, [cells[index]?.x ?? 0, cells[index]?.y ?? 0] as Point]));
};

/**
 * Lays a plan out with dagre and returns the same absolute {@link Geometry} the ELK
 * strategies produce, so the scene builder cannot tell the engines apart.
 */
export const layoutDagre = async (plan: LayoutPlan, options: LayoutOptions = {}): Promise<Geometry> => {
  const dagre = await loadDagre();
  const leafSize = options.leafSize ?? DEFAULT_LEAF_SIZE;
  const sizes = new Map<string, { width: number; height: number }>();
  const blocks = new Map<string, Block>();
  const sizeOf = (node: PlanNode): { readonly width: number; readonly height: number } => sizes.get(node.id) ?? leafSize;

  for (const container of containersBottomUp(plan.nodes)) {
    const block = layoutChildren(dagre, childrenOf(plan.nodes, container.id), plan.edges, sizeOf);
    blocks.set(container.id, shift(block, PADDING.left, PADDING.top));
    sizes.set(container.id, { ...paddedSize(block) });
  }

  const roots = childrenOf(plan.nodes, null);
  const origins = await packRoots(roots, sizes);
  const rootRects = new Map<string, Rect>(
    roots.map((root) => {
      const [x, y] = origins.get(root.id) ?? [0, 0];
      const size = sizeOf(root);
      return [root.id, { x, y, w: size.width, h: size.height }];
    }),
  );

  const compose = (containerId: string, base: Geometry): Geometry => {
    const origin = base.rects.get(containerId);
    const inner = blocks.get(containerId);
    if (origin === undefined || inner === undefined) return base;
    const placed = offsetGeometry({ rects: inner.rects, routes: inner.routes }, origin.x, origin.y);
    const merged = mergeGeometry(base, placed);
    return [...placed.rects.keys()].reduce((acc, id) => compose(id, acc), merged);
  };

  return roots.reduce<Geometry>((acc, root) => compose(root.id, acc), { rects: rootRects, routes: new Map() });
};
