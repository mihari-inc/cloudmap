// SPDX-License-Identifier: MIT

/**
 * The three ways a plan reaches ELK, and the rule that picks one.
 *
 * - **single**: one `INCLUDE_CHILDREN` pass over the whole tree. The measured
 *   default (`docs/perf.md`): 1 013 ms for 1 987 nodes, and it is the only pass
 *   that routes cross-container edges properly.
 * - **per-container**: one `SEPARATE_CHILDREN` pass per container, bottom-up, each
 *   laid-out container reused as a fixed-size node by its parent. ~1.8x faster and
 *   half the peak RSS, at the price of cross-container edges, which are then drawn
 *   as straight connectors. Used above the visible-node cap.
 * - **partition fallback**: the documented answer to elkjs #183. Every partitioned
 *   container is laid out on its own with its partitions and only one direction of
 *   each cross-zone pair (the lower edge id wins, so the choice is deterministic);
 *   the parent pass then routes what is left. The gate fixture passes natively on
 *   this machine, so this path is opt-in or crash-triggered - never silent.
 */
import { buildElkGraph } from './elk-graph.js';
import type { Geometry } from './geometry.js';
import { flattenElk, mergeGeometry, offsetGeometry } from './geometry.js';
import { VISIBLE_NODE_CAP } from './summarise.js';
import type { ElkRunner, LayoutPlan, LayoutStrategy, PlanEdge, PlanNode, PositionMap } from './types.js';

/** What every pass needs. */
export interface PassOptions {
  readonly seed?: number;
  readonly previousPositions?: PositionMap;
  readonly leafSize?: { readonly width: number; readonly height: number };
  readonly partition?: boolean;
  readonly strongInteractive?: boolean;
}

/** Decides between the single pass and the per-container passes. */
export const chooseStrategy = (visibleNodes: number, strategy: LayoutStrategy = 'auto', cap: number = VISIBLE_NODE_CAP): 'single' | 'per-container' =>
  strategy === 'auto' ? (visibleNodes > cap ? 'per-container' : 'single') : strategy;

/** Direct children of a container (`null` for the roots), in plan order. */
export const childrenOf = (nodes: readonly PlanNode[], parentId: string | null): readonly PlanNode[] =>
  nodes.filter((n) => n.parentId === parentId);

const isContainer = (nodes: readonly PlanNode[], id: string): boolean => nodes.some((n) => n.parentId === id);

/** Containers deepest-first, so a parent always sees its children already sized. */
export const containersBottomUp = (nodes: readonly PlanNode[]): readonly PlanNode[] => {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depthOf = (node: PlanNode, seen: ReadonlySet<string> = new Set()): number => {
    const parent = node.parentId === null || seen.has(node.id) ? undefined : byId.get(node.parentId);
    return parent === undefined ? 0 : depthOf(parent, new Set([...seen, node.id])) + 1;
  };
  return nodes
    .filter((n) => isContainer(nodes, n.id))
    .map((n) => ({ node: n, depth: depthOf(n) }))
    .sort((a, b) => b.depth - a.depth || a.node.id.localeCompare(b.node.id))
    .map((entry) => entry.node);
};

/** A sub-plan holding one container's direct children (each becomes a root of its own pass). */
const subPlan = (plan: LayoutPlan, containerId: string | null, edges: readonly PlanEdge[]): LayoutPlan => {
  const children = childrenOf(plan.nodes, containerId);
  const ids = new Set(children.map((c) => c.id));
  return {
    nodes: children.map((c) => ({ ...c, parentId: null })),
    edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
    hiddenNodes: 0,
    summaryNodes: 0,
  };
};

/**
 * A sub-plan rooted at one container: the container itself becomes the single root
 * so it still carries `partitioning.activate` on a real node, exactly as it does
 * in the single pass.
 */
const subtreePlan = (
  plan: LayoutPlan,
  containerId: string,
  edges: readonly PlanEdge[],
  parentOf: ReadonlyMap<string, string | null>,
): LayoutPlan => {
  const container = plan.nodes.find((n) => n.id === containerId);
  const kept = plan.nodes.filter((n) => isDescendantOf(parentOf, n.id, containerId));
  const nodes = container === undefined ? kept : [{ ...container, parentId: null }, ...kept];
  const ids = new Set(nodes.map((n) => n.id));
  return {
    nodes,
    edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
    hiddenNodes: 0,
    summaryNodes: 0,
  };
};

/** One `INCLUDE_CHILDREN` pass over the whole plan. */
export const runSinglePass = async (runner: ElkRunner, plan: LayoutPlan, options: PassOptions = {}): Promise<Geometry> => {
  const { graph } = buildElkGraph(plan, { ...options, hierarchy: 'INCLUDE_CHILDREN' });
  return flattenElk(await runner.run(graph));
};

/** Edges whose endpoints share a parent - the only ones a per-container pass can route. */
const localEdges = (plan: LayoutPlan): readonly PlanEdge[] => {
  const parentOf = new Map(plan.nodes.map((n) => [n.id, n.parentId]));
  return plan.edges.filter((e) => parentOf.get(e.from) === parentOf.get(e.to));
};

/**
 * Lays every container out on its own, bottom-up, then places the roots. Returns
 * absolute geometry for the whole tree; edges that cross a container boundary are
 * absent from `routes` and the caller draws them straight.
 */
export const runPerContainerPasses = async (runner: ElkRunner, plan: LayoutPlan, options: PassOptions = {}): Promise<Geometry> => {
  const edges = localEdges(plan);
  const sizes = new Map<string, { readonly width: number; readonly height: number }>();
  const local = new Map<string, Geometry>();

  for (const container of containersBottomUp(plan.nodes)) {
    const { graph } = buildElkGraph(subPlan(plan, container.id, edges), {
      ...options,
      hierarchy: 'SEPARATE_CHILDREN',
      fixedSizes: sizes,
      // These roots are one real container's children: their zone partitions are
      // that container's bands, so the graph root of this pass is not packable.
      rootContainerId: container.id,
    });
    const laid = await runner.run(graph);
    local.set(container.id, flattenElk(laid));
    sizes.set(container.id, { width: laid.width ?? 0, height: laid.height ?? 0 });
  }

  const { graph } = buildElkGraph(subPlan(plan, null, edges), { ...options, hierarchy: 'SEPARATE_CHILDREN', fixedSizes: sizes });
  const root = await runner.run(graph);
  const rootGeometry = flattenElk(root);

  const compose = (containerId: string, base: Geometry): Geometry => {
    const origin = base.rects.get(containerId);
    const inner = local.get(containerId);
    if (origin === undefined || inner === undefined) return base;
    const placed = offsetGeometry(inner, origin.x, origin.y);
    const merged = mergeGeometry(base, placed);
    return [...placed.rects.keys()].filter((id) => id !== containerId).reduce((acc, id) => compose(id, acc), merged);
  };

  return childrenOf(plan.nodes, null).reduce((acc, root_) => compose(root_.id, acc), rootGeometry);
};

/** Keeps one direction of every pair of nodes, the lower edge id winning. */
const dedupeOppositeEdges = (edges: readonly PlanEdge[]): readonly PlanEdge[] => {
  const kept = new Map<string, PlanEdge>();
  for (const edge of [...edges].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = [edge.from, edge.to].sort().join('|');
    if (!kept.has(key)) kept.set(key, edge);
  }
  return [...kept.values()];
};

/**
 * The documented partition fallback: each partitioned container laid out alone
 * with its partitions over acyclic edges, then a parent pass with those containers
 * fixed in size. Bands come out the same; cross-container edges the parent pass
 * cannot route are drawn straight by the caller.
 */
export const runPartitionFallback = async (
  runner: ElkRunner,
  plan: LayoutPlan,
  partitionedContainers: readonly string[],
  options: PassOptions = {},
): Promise<Geometry> => {
  const sizes = new Map<string, { readonly width: number; readonly height: number }>();
  const local = new Map<string, Geometry>();
  const parentOf = parentIndex(plan);
  const deduped = dedupeOppositeEdges(plan.edges);
  // Deepest first, so a partitioned container nested inside another one is laid
  // out - with its own partitions on its own graph root - before the container
  // that holds it, and enters that pass as a box of a size already decided.
  // Laying both out independently and then stamping the inner one's children at
  // the outer pass's guess of its origin is what put 22 nodes outside their
  // parent and left 20 edges hanging in mid-air on the seeded demo estate.
  const ordered = [...partitionedContainers].sort(
    (a, b) => depthIn(parentOf, b) - depthIn(parentOf, a) || a.localeCompare(b),
  );

  for (const containerId of ordered) {
    const inner = subtreePlan(plan, containerId, deduped, parentOf);
    // `rootId` makes the container the graph itself, which is the only place
    // elkjs reads `partitioning.activate` from - set on a nested node it is
    // silently ignored and the zones interleave (see `bands.ts`).
    const { graph } = buildElkGraph(inner, {
      ...options,
      hierarchy: 'INCLUDE_CHILDREN',
      partition: true,
      rootId: containerId,
      fixedSizes: sizes,
    });
    const laid = await runner.run(graph);
    // The graph *is* the container, so its own box is not among the flattened
    // rects: its size comes from the laid-out graph, and its children are already
    // at the container-relative origin the parent pass will shift them from.
    local.set(containerId, flattenElk(laid));
    sizes.set(containerId, { width: laid.width ?? 0, height: laid.height ?? 0 });
  }

  const outerNodes = plan.nodes.filter((n) => !partitionedContainers.some((id) => n.parentId === id || isDescendantOf(parentOf, n.id, id)));
  const outerIds = new Set(outerNodes.map((n) => n.id));
  const outer: LayoutPlan = {
    nodes: outerNodes,
    edges: plan.edges.filter((e) => outerIds.has(e.from) && outerIds.has(e.to)),
    hiddenNodes: 0,
    summaryNodes: 0,
  };
  const { graph } = buildElkGraph(outer, { ...options, hierarchy: 'INCLUDE_CHILDREN', partition: false, fixedSizes: sizes });
  const base = flattenElk(await runner.run(graph));

  // Shallowest first, the mirror of the layout order: a nested container only has
  // an origin to be stamped at once the container holding it has been merged in.
  return [...ordered].reverse().reduce((acc, containerId) => {
    const origin = acc.rects.get(containerId);
    const inner = local.get(containerId);
    return origin === undefined || inner === undefined ? acc : mergeGeometry(acc, offsetGeometry(inner, origin.x, origin.y));
  }, base);
};

/** How many ancestors `id` has, given the plan's parent index. */
const depthIn = (parentOf: ReadonlyMap<string, string | null>, id: string): number => {
  const seen = new Set<string>();
  let cursor = parentOf.get(id) ?? null;
  let depth = 0;
  while (cursor !== null && !seen.has(cursor)) {
    depth += 1;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return depth;
};

/** `id → parentId`, built once per pass: walking it per node rebuilt it n times. */
const parentIndex = (plan: LayoutPlan): ReadonlyMap<string, string | null> => new Map(plan.nodes.map((n) => [n.id, n.parentId]));

/** `true` when `id` sits anywhere below `ancestorId`, given the plan's parent index. */
const isDescendantOf = (parentOf: ReadonlyMap<string, string | null>, id: string, ancestorId: string): boolean => {
  const seen = new Set<string>();
  let cursor = parentOf.get(id) ?? null;
  while (cursor !== null && !seen.has(cursor)) {
    if (cursor === ancestorId) return true;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return false;
};
