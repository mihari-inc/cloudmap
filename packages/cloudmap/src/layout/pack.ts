// SPDX-License-Identifier: MIT

/**
 * Which containers are laid out as a packed grid instead of a layer stack, and
 * why (`05-TECH-DOC.md` §5, phase-0 risk table: "one unreadable column").
 *
 * `layered` orders by edge, never by area. A container whose children carry a
 * handful of sparse edges therefore gets one layer per edge chain and stacks
 * everything else inside it: the seeded demo estate came out 2266 x 5589 - a
 * 1:2.47 sliver that `fitToView` shrank to a 12 px tile, measured in the running
 * app. `rectpacking` exists for exactly that shape and elkjs honours it on a
 * nested node, so the question is not *how* to pack but *which* containers may
 * be packed, because packing is not free:
 *
 * - `rectpacking` routes no edges, and elkjs rejects the whole graph when an
 *   edge crosses from a `layered` node into a packed one ("The source or the
 *   target of edge … could not be found"), so every edge touching a packed
 *   container's subtree has to leave the ELK graph and be drawn as a straight
 *   connector - the same trade the per-container strategy already makes;
 * - `partitioning` is a `layered` feature, so a packed container gets no
 *   availability-zone bands. A partitioned container is therefore never packed
 *   *for free*; the budget rule does pack one, because a band nobody can read
 *   inside a 1:2.5 column is worth less than the column being gone.
 *
 * Three rules, one predicate. The **free** rule packs a container no edge
 * touches: nothing is paid, so a plain bag of tiles is packed from
 * {@link PACK_MIN_CHILDREN} up. The **ragged** rule pays the same nothing for a
 * container whose subtree holds no edge this pass can still route. The **budget**
 * rule is the only one that buys its way out, at the price of straight connectors
 * and of the container's bands, and it is taken when `layered` would give the
 * container a shape a reader cannot use - either the column
 * {@link CONTAINER_ASPECT_BUDGET} names or the sprawl {@link CONTAINER_AREA_BUDGET}
 * names.
 *
 * What `layered` *would* give it is measured, not assumed: `stack-estimate.ts`
 * lays the children out into the layers ELK would - the longest path over the
 * edges between them, or the partition indices when ELK assigns those itself -
 * because both errors are expensive. Reading a connected container as one column
 * packs a container `layered` had already laid out well and throws its routed
 * edges away; reading a partitioned one as an edge chain waves through the very
 * containers that make the map unreadable.
 *
 * Everything here is a pure function of the plan - no layout is run - so the
 * decision is identical on every scan of the same estate, which is what the
 * seeded re-layout of `05-TECH-DOC.md` §5.2 needs.
 */
import { DEFAULT_LEAF_SIZE, PADDING, spacingForDepth } from './elk-options.js';
import { childEdgesOf, edgeChains, hasRoutableEdge, reachable } from './edge-reach.js';
import { layeredBox } from './stack-estimate.js';
import type { Box, ChildEdge, SizedChild } from './stack-estimate.js';
import type { LayoutPlan, PlanNode } from './types.js';

export type { Box } from './stack-estimate.js';

/**
 * Below this many children a single column is a legible shape, and switching a
 * container to a second algorithm buys little while making its outline depend on
 * a leaf count that moves between scans - which the seeded re-layout of
 * `05-TECH-DOC.md` §5.2 has to keep still.
 */
export const PACK_MIN_CHILDREN = 8;

/**
 * Height over width a container may reach before it is packed. `n` equal tiles
 * always fit a `ceil(sqrt(n))`-column grid, which is about 1:1, so 3:1 leaves a
 * whole extra factor of slack for edge routing on top of what a grid gives for
 * free. The fixtures the project already treats as acceptable peak at 1.29:1,
 * so the budget costs them nothing; only the column busts it.
 */
export const CONTAINER_ASPECT_BUDGET = 3;

/**
 * How many times the area of the packed grid `layered` may occupy before the
 * container is packed anyway, whatever its shape.
 *
 * The aspect budget catches the column and nothing else, and the column is not
 * the only way `layered` ruins a map. A *partitioned* container is never a
 * column - ELK assigns one layer per zone - so it busts no aspect while spreading
 * its children over a box several times the grid's: measured on the seeded demo
 * estate, `main` comes out 2248 x 1384 (0.62:1, well inside every budget) where
 * the grid gives 1064 x 660, and `eu-west-1` 2920 x 4228 against 1416 x 909. Each
 * container passes; the scene they add up to is 3792 x 4272 and its tile arrives
 * 15.9 px wide.
 *
 * Two is where the box stops being mostly content. `rectpacking` fills rows and
 * wastes only its own gutters, while a stack pays the margin beside every child
 * narrower than its layer, so at 2x more than half of the container is margin.
 * Measured across every fixture: the shapes the project already accepts peak at
 * 1.39x - a bag of eight tiles with one edge through it, and the demo's `dr` -
 * and the containers that produce the unreadable scene start at 3.01x. The
 * budget sits in the middle of that gap, not at either edge of it.
 */
export const CONTAINER_AREA_BUDGET = 2;

/** Fewer children than this cannot make a column tall enough to be worth packing. */
export const BUDGET_PACK_MIN_CHILDREN = 3;

/**
 * Fewer boxes than this cannot make a stack ragged enough to be worth packing:
 * two boxes in one layer waste only the narrower one's margin, and from three on
 * a grid has somewhere to put the second row. The same floor as the budget rule,
 * named apart because it counts boxes of unlike size rather than tiles.
 */
export const RAGGED_PACK_MIN_CHILDREN = 3;

/** Aspect ratio asked of `rectpacking`; the value the free rule has always used. */
export const PACK_ASPECT_RATIO = 1.6;

/** Ids that any edge of the plan names, so a container can tell if its content is connected. */
const connectedIds = (plan: LayoutPlan): ReadonlySet<string> => new Set(plan.edges.flatMap((e) => [e.from, e.to]));

/** `parentId → children`, unsorted: only counts and sizes are read here. */
const childrenIndex = (nodes: readonly PlanNode[]): ReadonlyMap<string, readonly PlanNode[]> => {
  const index = new Map<string, PlanNode[]>();
  for (const node of nodes) {
    if (node.parentId === null) continue;
    index.set(node.parentId, [...(index.get(node.parentId) ?? []), node]);
  }
  return index;
};

/** Ancestor count, cycle-safe: the plan is a tree but nothing here may loop on a bad one. */
const depthOf = (parentOf: ReadonlyMap<string, string | null>, id: string): number => {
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

/** Zone names of a plan, sorted, mapped to the partition index ELK gives them. */
const zoneIndexOf = (nodes: readonly PlanNode[]): ReadonlyMap<string, number> =>
  new Map([...new Set(nodes.flatMap((n) => (n.zone === undefined ? [] : [n.zone])))].sort().map((zone, at) => [zone, at]));

/**
 * The layer ELK puts each child in when the container is partitioned: its zone's
 * index, and one trailing partition for every zone-less child - the same
 * assignment `elk-graph.ts` writes onto the nodes.
 */
const partitionsOf = (kids: readonly PlanNode[], zoneIndex: ReadonlyMap<string, number>): ReadonlyMap<string, number> =>
  new Map(kids.map((kid) => [kid.id, kid.zone === undefined ? zoneIndex.size : (zoneIndex.get(kid.zone) ?? zoneIndex.size)]));

/** `kids` zipped with the boxes the caller sized them at, for the estimator. */
const sized = (kids: readonly PlanNode[], sizes: readonly Box[]): readonly SizedChild[] =>
  kids.map((kid, at) => ({ id: kid.id, box: sizes[at] ?? DEFAULT_LEAF_SIZE }));

/**
 * The box `rectpacking` gives a container, from the area of its children plus one
 * spacing gutter each, spread over {@link PACK_ASPECT_RATIO}. An estimate, not a
 * promise: it only has to be right about *shape*, because all the caller asks is
 * whether the parent will in turn stack past its own budget.
 */
const packedBox = (children: readonly Box[], spacing: number): Box => {
  const area = children.reduce((total, c) => total + (c.width + spacing) * (c.height + spacing), 0);
  const width = Math.max(Math.sqrt(area * PACK_ASPECT_RATIO), ...children.map((c) => c.width));
  return {
    width: width + PADDING.left + PADDING.right,
    height: area / width + PADDING.top + PADDING.bottom,
  };
};

/** Arguments of {@link packPlan}. */
export interface PackInput {
  /** Containers ELK partitions; their layers are the zone bands, so they are never packed. */
  readonly partitioned?: ReadonlySet<string>;
  /** Leaf box size, when the caller overrides {@link DEFAULT_LEAF_SIZE}. */
  readonly leafSize?: Box;
  /** Sizes of containers an earlier pass already laid out; those are leaves here. */
  readonly fixedSizes?: ReadonlyMap<string, Box>;
}

/** What {@link packPlan} decided. */
export interface PackPlan {
  /** Containers laid out as a packed grid; sorted order is irrelevant to the caller. */
  readonly containers: ReadonlySet<string>;
  /**
   * The box every container is estimated to occupy - packed or stacked - which is
   * what lets a caller put a packed container's children in shelf order. Leaves
   * are absent: they are all {@link PackInput.leafSize}.
   */
  readonly sizes: ReadonlyMap<string, Box>;
  /**
   * `true` when the pass's **root** children want the same treatment. A root is
   * not a node, so nothing can carry `pack` for it: the decision is applied to
   * the graph's own `elk.algorithm` by `elk-graph.ts`, which is the only place
   * that knows whether this pass has a real container for a root.
   */
  readonly root: boolean;
}

/** What {@link packs} needs to know about the container it is judging. */
interface PackContext {
  readonly connected: ReadonlySet<string>;
  readonly children: ReadonlyMap<string, readonly PlanNode[]>;
  /** `true` when this container carries ELK partitions, so packing would cost its bands. */
  readonly partitioned: boolean;
  /** `true` when an edge this pass can still route touches the container's subtree. */
  readonly routed: boolean;
  /** The edges `layered` would turn into layers: those crossing between two direct children. */
  readonly childEdges: readonly ChildEdge[];
  /** Zone to partition index, for the layers ELK assigns a partitioned container. */
  readonly zoneIndex: ReadonlyMap<string, number>;
}

/** The box `layered` is expected to give this container, partitions included. */
const layeredShape = (
  kids: readonly PlanNode[],
  sizes: readonly Box[],
  spacing: number,
  context: PackContext,
): Box =>
  layeredBox(
    sized(kids, sizes),
    spacing,
    context.childEdges,
    context.partitioned ? partitionsOf(kids, context.zoneIndex) : undefined,
  );

/** The three rules, for one already-sized set of children. */
const packs = (kids: readonly PlanNode[], sizes: readonly Box[], spacing: number, context: PackContext): boolean => {
  // A bag of plain tiles nothing connects: packing costs nothing at all, and
  // {@link PACK_MIN_CHILDREN} is the whole rule for it. Below that count there
  // is no connector to trade away, so packing would only buy an outline that
  // moves with the leaf count between scans.
  const bag = kids.every((kid) => !context.connected.has(kid.id) && (context.children.get(kid.id) ?? []).length === 0);
  if (bag) return kids.length >= PACK_MIN_CHILDREN && !context.partitioned;
  // The same "packing costs nothing" rule, said about what it always meant. A
  // container is free to pack when no edge this pass can *route* touches its
  // subtree - not only when its children are bare tiles. That is not a corner
  // case: every one of the seeded demo estate's 71 edges ends inside a container
  // the rules above already packed, so under the Infrastructure preset the graph
  // reaches ELK with zero edges and every container in it is a bag of boxes.
  //
  // `layered` gives such a container one layer, which is one column: as wide as
  // its widest child and as tall as all of them together. With tiles that is the
  // familiar sliver; with boxes of unlike size it is a ragged stack that hides
  // inside the aspect budget - the demo's `account` holds three regions 1592, 792
  // and 738 wide, comes out 1624 x 2226 at a perfectly respectable 1.37:1, and
  // wastes 31% of itself on the margin beside the two narrow ones. `rectpacking`
  // puts those two side by side and returns 2100 x 1337, which is what lifts the
  // scene's tile from 30.6 px to a readable one.
  //
  // Bands are the one thing this rule will not spend: unlike the budget rule it
  // steps aside for a partitioned container, because a free pack that costs a
  // band is not free.
  if (!context.routed) return kids.length >= RAGGED_PACK_MIN_CHILDREN && !context.partitioned;
  // The budget rule, for everything a routed connector still touches: the shape
  // is unreadable, so straight connectors and the loss of the bands are the
  // cheaper of the two prices. Two shapes are unreadable, not one - the column
  // {@link CONTAINER_ASPECT_BUDGET} names, and the sprawl
  // {@link CONTAINER_AREA_BUDGET} names, which a partitioned container reaches
  // without ever leaving the aspect budget.
  //
  // What `layered` would really do is the whole question, and it is asked of
  // `stack-estimate.ts` rather than assumed: an edge between two of these
  // children is what makes a second layer, so a connected container is not the
  // column the one-layer estimate predicts and must not be bought out of one.
  if (kids.length < BUDGET_PACK_MIN_CHILDREN) return false;
  const stacked = layeredShape(kids, sizes, spacing, context);
  const grid = packedBox(sizes, spacing);
  return (
    stacked.height / stacked.width > CONTAINER_ASPECT_BUDGET ||
    stacked.width * stacked.height > grid.width * grid.height * CONTAINER_AREA_BUDGET
  );
};

/**
 * What of a plan is laid out as a packed grid: its containers, deepest decided
 * first so a parent judges its children at the size they will really have, and
 * the root of the pass itself.
 *
 * The root matters because it is a container in everything but name. `layered`
 * stacks its unconnected children in one layer exactly as it does inside a node,
 * and with no view at all the seeded demo estate leaves ~60 resources parented to
 * nothing: 2128 x 6464, a 3.04:1 scene whose tile arrives 10.5 px wide.
 *
 * @param plan the grouped, summarised plan
 * @param input partitioned containers, leaf size, sizes fixed by an earlier pass
 */
export const packPlan = (plan: LayoutPlan, input: PackInput = {}): PackPlan => {
  const children = childrenIndex(plan.nodes);
  const parentOf = new Map(plan.nodes.map((n) => [n.id, n.parentId]));
  const connected = connectedIds(plan);
  const partitioned = input.partitioned ?? new Set<string>();
  const leaf = input.leafSize ?? DEFAULT_LEAF_SIZE;
  const fixed = input.fixedSizes ?? new Map<string, Box>();
  const containers = plan.nodes
    .filter((node) => (children.get(node.id) ?? []).length > 0 && !fixed.has(node.id))
    .map((node) => ({ node, depth: depthOf(parentOf, node.id) }))
    .sort((a, b) => b.depth - a.depth || a.node.id.localeCompare(b.node.id));

  const packed = new Set<string>();
  const boxes = new Map<string, Box>();
  const boxOf = (id: string): Box => fixed.get(id) ?? boxes.get(id) ?? leaf;
  const chains = edgeChains(plan, parentOf);
  const zoneIndex = zoneIndexOf(plan.nodes);
  const blocked = (): ReadonlySet<string> => new Set([...packed, ...fixed.keys()]);

  for (const { node, depth } of containers) {
    const kids = children.get(node.id) ?? [];
    const spacing = spacingForDepth(depth + 1);
    const sizes = kids.map((kid) => boxOf(kid.id));
    const here = blocked();
    const routed = hasRoutableEdge(chains, here, node.id);
    const childEdges = childEdgesOf(chains, here, node.id);
    const context: PackContext = { connected, children, partitioned: partitioned.has(node.id), routed, childEdges, zoneIndex };
    if (packs(kids, sizes, spacing, context)) {
      packed.add(node.id);
      boxes.set(node.id, packedBox(sizes, spacing));
    } else {
      boxes.set(node.id, layeredShape(kids, sizes, spacing, context));
    }
  }

  // The root's own children, judged by the same two rules at the spacing
  // `rootOptions()` gives depth 0. A root whose children span several zones is
  // left alone whatever its shape: the graph root is the *only* node elkjs reads
  // `partitioning.activate` from, so packing it would cost every band there is.
  const roots = plan.nodes.filter((node) => node.parentId === null);
  const rootZones = new Set(roots.flatMap((node) => (node.zone === undefined ? [] : [node.zone])));
  const root =
    roots.length > 0 &&
    packs(roots, roots.map((node) => boxOf(node.id)), spacingForDepth(0), {
      connected,
      children,
      partitioned: rootZones.size > 1,
      // Every edge of the plan hangs off the root, so it is routed unless every
      // one of them has already been swallowed by a packed or fixed container.
      routed: chains.some((edge) => reachable(edge.from, blocked()) && reachable(edge.to, blocked())),
      childEdges: childEdgesOf(chains, blocked(), null),
      zoneIndex,
    });
  return { containers: packed, sizes: boxes, root };
};

/**
 * The containers of a plan that are laid out as a packed grid - {@link packPlan}
 * without its root decision, for the callers that only place nodes.
 */
export const packedContainers = (plan: LayoutPlan, input: PackInput = {}): ReadonlySet<string> =>
  packPlan(plan, input).containers;

/** `true` when `id` sits anywhere below one of `ancestors`. */
export const insideAny = (parentOf: ReadonlyMap<string, string | null>, ancestors: ReadonlySet<string>, id: string): boolean => {
  if (ancestors.size === 0) return false;
  const seen = new Set<string>();
  let cursor = parentOf.get(id) ?? null;
  while (cursor !== null && !seen.has(cursor)) {
    if (ancestors.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return false;
};

/**
 * The containers that still get availability-zone bands: partitioned, minus the
 * ones the budget rule packs. `rectpacking` ignores `partitioning.activate`, so a
 * band drawn over a packed container would be a bounding box of whatever the
 * packer happened to put side by side - exactly the lie `bands.ts` exists to
 * prevent. The pipeline and the graph builder must agree on this list, so it is
 * computed here, once, from the plan.
 */
export const bandableContainers = (
  partitioned: readonly string[],
  packed: ReadonlySet<string>,
): readonly string[] => partitioned.filter((id) => !packed.has(id));
