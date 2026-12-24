// SPDX-License-Identifier: MIT

/**
 * Stage 4 of the pipeline: the plan becomes ELK JSON.
 *
 * Three things happen here that nothing downstream can repair:
 *
 * - **children are emitted in model order** (kind rank, label, id) so ELK's
 *   `considerModelOrder` tie-breaks the same way on every run;
 * - **availability-zone bands are ELK partitions**: every container whose
 *   children carry a `zone` gets `partitioning.activate`, and each such child
 *   gets the index of its zone (zones sorted by name, index 0 leftmost in
 *   `RIGHT` direction). A band computed after the fact cannot work - without
 *   partition awareness the layer sweep interleaves the zones and no contiguous
 *   band exists;
 * - **an edge is declared on the lowest common ancestor** of its endpoints, which
 *   is what `INCLUDE_CHILDREN` needs to route across the hierarchy.
 */
import { compareNodes } from './group.js';
import { DEFAULT_LEAF_SIZE, PACK_OPTIONS, PARTITION_ACTIVATE, containerOptions, leafOptions, rootOptions } from './elk-options.js';
import { bandableContainers, insideAny, packPlan } from './pack.js';

export { PACK_MIN_CHILDREN } from './pack.js';
import type { HierarchyHandling } from './elk-options.js';
import type { ElkEdge, ElkNode, LayoutPlan, PlanNode, PositionMap } from './types.js';

/** Options of {@link buildElkGraph}. */
export interface ElkGraphOptions {
  readonly hierarchy?: HierarchyHandling;
  readonly seed?: number;
  readonly previousPositions?: PositionMap;
  readonly leafSize?: { readonly width: number; readonly height: number };
  /** `false` builds the same graph without any partition option (the fallback path). */
  readonly partition?: boolean;
  /** Restricts the graph to this container's subtree; the container becomes the root. */
  readonly rootId?: string;
  /**
   * The real container whose children are this pass's roots, when a pass lays a
   * container out from the outside (`runPerContainerPasses`). Its roots' zone
   * partitions become that container's bands, so such a root is never packed.
   * Absent means the roots are the estate's own, whose partitions no band can
   * ever draw - `buildScene` bands plan nodes, and the graph root is not one.
   */
  readonly rootContainerId?: string;
  /** Fixed sizes for children already laid out by an earlier pass. */
  readonly fixedSizes?: ReadonlyMap<string, { readonly width: number; readonly height: number }>;
  /** Opt-in: let seeded coordinates drive ELK's layering and placement. */
  readonly strongInteractive?: boolean;
}

/** What {@link buildElkGraph} produced, plus what the scene builder needs to know. */
export interface ElkGraphBuild {
  readonly graph: ElkNode;
  /** Containers that carry `partitioning.activate`, sorted by id. */
  readonly partitionedContainers: readonly string[];
  /** Zone name to partition index, sorted by name. */
  readonly zoneIndex: ReadonlyMap<string, number>;
  /** Plan nodes by id, for the scene builder. */
  readonly nodesById: ReadonlyMap<string, PlanNode>;
}

/** Zone names of a plan, sorted, mapped to their partition index. */
export const zoneIndexOf = (nodes: readonly PlanNode[]): ReadonlyMap<string, number> => {
  const zones = [...new Set(nodes.flatMap((n) => (n.zone === undefined ? [] : [n.zone])))].sort();
  return new Map(zones.map((zone, index) => [zone, index]));
};

const childrenIndex = (nodes: readonly PlanNode[]): ReadonlyMap<string, readonly PlanNode[]> => {
  const index = new Map<string, PlanNode[]>([['', []]]);
  for (const node of nodes) index.set(node.id, index.get(node.id) ?? []);
  for (const node of nodes) {
    const key = node.parentId ?? '';
    index.set(key, [...(index.get(key) ?? []), node]);
  }
  return new Map([...index].map(([key, list]) => [key, [...list].sort(compareNodes)]));
};

const ancestorsOf = (nodesById: ReadonlyMap<string, PlanNode>, id: string): readonly string[] => {
  const chain: string[] = [];
  let cursor: string | null = id;
  while (cursor !== null && !chain.includes(cursor)) {
    chain.push(cursor);
    cursor = nodesById.get(cursor)?.parentId ?? null;
  }
  return chain.reverse();
};

/** Container an edge must be declared on: the LCA, or its parent when the LCA is an endpoint. */
const edgeContainer = (nodesById: ReadonlyMap<string, PlanNode>, from: string, to: string): string => {
  const a = ancestorsOf(nodesById, from);
  const b = ancestorsOf(nodesById, to);
  const shared = a.filter((id, i) => b[i] === id);
  const lca = shared[shared.length - 1];
  if (lca === undefined) return '';
  return lca === from || lca === to ? (nodesById.get(lca)?.parentId ?? '') : lca;
};

/**
 * Edges of the plan, grouped by the container they are declared on. An edge whose
 * end sits inside `unroutable` is left out: that end is either a node this pass
 * does not emit at all (an ancestor was pinned to a fixed size by an earlier
 * pass) or one `rectpacking` will place, and elkjs rejects the **whole graph**
 * when an edge names a node its layered run cannot find rather than skipping the
 * edge. What is left out here is drawn as a straight connector by `buildScene`.
 */
const edgesByContainer = (
  plan: LayoutPlan,
  nodesById: ReadonlyMap<string, PlanNode>,
  unroutable: ReadonlySet<string>,
): ReadonlyMap<string, readonly ElkEdge[]> => {
  const parentOf = new Map([...nodesById].map(([id, node]) => [id, node.parentId]));
  const index = new Map<string, ElkEdge[]>();
  for (const edge of [...plan.edges].sort((x, y) => x.id.localeCompare(y.id))) {
    if (!nodesById.has(edge.from) || !nodesById.has(edge.to)) continue;
    if (insideAny(parentOf, unroutable, edge.from) || insideAny(parentOf, unroutable, edge.to)) continue;
    const container = edgeContainer(nodesById, edge.from, edge.to);
    const elkEdge: ElkEdge = { id: edge.id, sources: [edge.from], targets: [edge.to] };
    index.set(container, [...(index.get(container) ?? []), elkEdge]);
  }
  return index;
};

/**
 * Containers whose children span **more than one** zone - the ones that become ELK
 * partitions and therefore the ones that get availability-zone bands.
 *
 * A container holding a single zone is deliberately left out. Partitioning it would
 * be a no-op (one group), and banding it would draw the zone a second time: importers
 * give a leaf the zone of the subnet holding it, so every subnet has zoned children
 * while sitting inside one zone itself, already shown by the enclosing VPC band. The
 * duplicate band also printed its label over the container's own.
 */
export const partitionedContainersOf = (nodes: readonly PlanNode[]): readonly string[] => {
  const zonesByContainer = new Map<string, Set<string>>();
  for (const node of nodes) {
    if (node.zone === undefined || node.parentId === null) continue;
    const zones = zonesByContainer.get(node.parentId) ?? new Set<string>();
    zones.add(node.zone);
    zonesByContainer.set(node.parentId, zones);
  }
  return [...zonesByContainer.entries()].flatMap(([id, zones]) => (zones.size > 1 ? [id] : [])).sort();
};

/**
 * Builds the ELK graph of a plan. Pure: the plan is read, a fresh graph is
 * returned, and `previousPositions` only seeds `x`/`y` and `elk.position`.
 */
export const buildElkGraph = (plan: LayoutPlan, options: ElkGraphOptions = {}): ElkGraphBuild => {
  const nodesById = new Map(plan.nodes.map((n) => [n.id, n]));
  const children = childrenIndex(plan.nodes);
  const zoneIndex = zoneIndexOf(plan.nodes);
  const partitionsOn = options.partition !== false;
  const declared = partitionsOn ? partitionedContainersOf(plan.nodes) : [];
  const leafSize = options.leafSize ?? DEFAULT_LEAF_SIZE;
  const decision = packPlan(plan, {
    partitioned: new Set(declared),
    leafSize,
    ...(options.fixedSizes === undefined ? {} : { fixedSizes: options.fixedSizes }),
  });
  // `pack` is an option of a *nested* node. The root of a pass is laid out by
  // `rootOptions()`, which is always `layered`, so marking it packed changes
  // nothing about its own shape - while `bandableContainers` below still drops it,
  // stripping the partition indices of its children. Measured on `dr` of the
  // seeded demo estate, laid out as its own root by `runPartitionFallback`: the
  // budget rule packed it, its two zones lost their indices, and the container
  // came out 184 x 644 (3.50:1) - one tile wide, the exact column the rule exists
  // to remove. A pass root keeps its partitions instead; the container it is
  // nested in is free to pack it in the pass that actually holds it.
  const packed =
    options.rootId === undefined ? decision.containers : new Set([...decision.containers].filter((id) => id !== options.rootId));
  // A packed container is laid out by `rectpacking`, which knows nothing of
  // partitions, so it is not one of the containers that get bands.
  const partitioned = new Set(bandableContainers(declared, packed));
  const edges = edgesByContainer(plan, nodesById, new Set([...packed, ...(options.fixedSizes?.keys() ?? [])]));
  const roots = options.rootId === undefined ? (children.get('') ?? []) : (children.get(options.rootId) ?? []);
  // The root of a pass is a container too: a per-container pass hands ELK the
  // children of one VPC as roots, and they still need their zone partitions.
  // It is also the *only* placement elkjs actually reads: `partitioning.activate`
  // is honoured on the graph the layered algorithm runs on and ignored on a
  // nested node, which is why `rootId` exists (see `bands.ts`).
  const rootZoned = partitionsOn && new Set(roots.flatMap((n) => (n.zone === undefined ? [] : [n.zone]))).size > 1;
  // The root is a container in everything but name, and `layered` gives it the
  // same column: with no view at all the seeded demo estate parents 65 resources
  // to nothing and came out 2128 x 6464, a 3.04:1 scene whose tile arrives 10.5 px
  // wide. Nothing can carry `pack` for a root, so the decision lands on the
  // graph's own algorithm.
  //
  // Only the estate's own roots may take it. A `rootId` pass and a
  // `rootContainerId` pass both root on a real container, whose partitions
  // `buildScene` really does draw as bands; the estate's roots are the synthetic
  // graph node, which is not a plan node and so is never banded - its partitions
  // buy an invisible left-to-right zone order and pay for it with the column.
  //
  // Measured on elkjs 0.12: `elk.algorithm` is *not* inherited by child nodes (a
  // nested `layered` container stays 152 x 588 under either root), and a
  // `rectpacking` root ignores the edges declared on it instead of rejecting the
  // graph - they reach `buildScene` unrouted and are drawn straight, while the
  // edges declared on nested containers are still routed.
  const packRoot = options.rootId === undefined && options.rootContainerId === undefined && decision.root;
  const rootPartitioned = rootZoned && !packRoot;
  const anyPartitions = rootPartitioned || partitioned.size > 0;
  const previous = options.previousPositions ?? {};
  const seededRun = Object.keys(previous).length > 0;

  /** The box a child is expected to occupy, as {@link packPlan} estimated it. */
  const boxOf = (id: string): { readonly width: number; readonly height: number } =>
    options.fixedSizes?.get(id) ?? decision.sizes.get(id) ?? leafSize;

  /**
   * Model order for a `layered` container, shelf order for a packed one.
   *
   * `rectpacking` fills rows in model order and gives each row the height of its
   * tallest box, so a short box placed before a tall one closes its row early and
   * the boxes after it start a new one that nothing fills. Sorting by height,
   * tallest first, is the first-fit-decreasing-height order that row packers are
   * written for. Measured on the seeded demo estate's account, whose three regions
   * arrive as 1052, 420 and 614 tall: model order lays them out 2464 x 1758, shelf
   * order 2410 x 1564 - the whole difference between a 38.7 px tile and a 42.3 px
   * one.
   *
   * The sort is stable and `kids` arrives in model order, so tiles of equal height
   * - every leaf in the package is {@link DEFAULT_LEAF_SIZE} - keep the order they
   * had. Only boxes of unlike size move, which is the only case this is about.
   */
  const shelfOrder = (kids: readonly PlanNode[], pack: boolean): readonly PlanNode[] =>
    pack ? [...kids].sort((a, b) => boxOf(b.id).height - boxOf(a.id).height || compareNodes(a, b)) : kids;

  const build = (node: PlanNode, depth: number): ElkNode => {
    const kids = children.get(node.id) ?? [];
    const seeded = previous[node.id];
    const position = seeded === undefined ? undefined : { x: seeded.x, y: seeded.y };
    // Every child of a partitioned container needs an index: ELK only guarantees
    // partition order when no node is left out, so zone-less children (a security
    // group, a gateway) share one trailing partition after the zones.
    const inPartitionedParent = node.parentId === null ? rootPartitioned : partitioned.has(node.parentId);
    const partitionIndex = inPartitionedParent ? (node.zone === undefined ? zoneIndex.size : zoneIndex.get(node.zone)) : undefined;
    const own = edges.get(node.id) ?? [];
    const fixed = options.fixedSizes?.get(node.id);
    const box = fixed ?? (seeded === undefined ? leafSize : { width: seeded.width, height: seeded.height });
    if (kids.length === 0 || fixed !== undefined) {
      return {
        id: node.id,
        layoutOptions: leafOptions({
          ...(partitionIndex === undefined ? {} : { partitionIndex }),
          ...(position === undefined ? {} : { position }),
        }),
        width: box.width,
        height: box.height,
        ...(position === undefined ? {} : position),
      };
    }
    // Layered orders by edge and never by area, so a container of tiles came out
    // one tile wide and n tiles tall. `rectpacking` is the ELK algorithm for that
    // shape and elkjs honours it on a nested node; `pack.ts` owns the decision of
    // which containers may pay its price (no routed edges, no zone bands).
    const pack = packed.has(node.id);
    return {
      id: node.id,
      layoutOptions: containerOptions({
        depth,
        pack,
        partition: partitioned.has(node.id),
        interactive: seededRun,
        partitioned: anyPartitions,
        strongInteractive: options.strongInteractive === true,
        ...(partitionIndex === undefined ? {} : { partitionIndex }),
        ...(position === undefined ? {} : { position }),
      }),
      children: shelfOrder(kids, pack).map((kid) => build(kid, depth + 1)),
      ...(own.length === 0 ? {} : { edges: own }),
      ...(position === undefined ? {} : position),
    };
  };

  const rootEdges = edges.get(options.rootId ?? '') ?? [];
  // Measured on elkjs 0.12: a graph laid out with `SEPARATE_CHILDREN` drops the
  // partition constraint entirely (two partitioned boxes come out stacked in one
  // layer), while `INCLUDE_CHILDREN` honours it. A partitioned pass is flat by
  // construction - its children are fixed-size boxes - so the two modes are
  // otherwise the same graph, and the partitioned one has to use this mode.
  const hierarchy = rootPartitioned ? 'INCLUDE_CHILDREN' : options.hierarchy;
  const graph: ElkNode = {
    id: options.rootId ?? 'root',
    layoutOptions: {
      ...rootOptions({
        ...(hierarchy === undefined ? {} : { hierarchy }),
        ...(options.seed === undefined ? {} : { seed: options.seed }),
        previousPositions: previous,
        partitioned: anyPartitions,
        strongInteractive: options.strongInteractive === true,
      }),
      ...(packRoot ? PACK_OPTIONS : {}),
      ...(rootPartitioned ? { [PARTITION_ACTIVATE]: 'true' } : {}),
    },
    children: shelfOrder(roots, packRoot).map((root) => build(root, 0)),
    edges: rootEdges,
  };
  return { graph, partitionedContainers: [...partitioned].sort(), zoneIndex, nodesById };
};
