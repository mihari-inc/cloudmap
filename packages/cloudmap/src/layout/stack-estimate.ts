// SPDX-License-Identifier: MIT

/**
 * The box `layered` is expected to give a container, from its children's boxes
 * and the edges that connect them.
 *
 * `pack.ts` decides whether a container busts the aspect budget by comparing the
 * shape `layered` would give it against the shape `rectpacking` would. That
 * comparison is only as good as the `layered` estimate, and the cheap estimate -
 * "one layer, so one column as wide as the widest child and as tall as all of
 * them" - is right about exactly one container: the one no edge connects.
 *
 * `layered` orders by edge. An edge between two of a container's own children is
 * what *creates* a second layer, so a connected container is not a column at all:
 * eight tiles with one edge between two of them come out two layers wide and
 * seven tiles tall - 312 x 732, 2.35:1 - where the one-column estimate predicts
 * 152 x 836, 5.50:1. Estimating that container as a column is what made the
 * budget rule pack a container `layered` had already laid out acceptably, paying
 * straight connectors and losing bands for a column that was never going to
 * appear.
 *
 * With no edges this reduces, term for term, to the one-column estimate: a single
 * layer as wide as the widest child and as tall as the stack. It is an estimate
 * and not a promise - it only has to be right about *shape*, because all the
 * caller asks is whether the container busts a ratio.
 *
 * Partitions override all of it. `partitioning.activate` *assigns* the layers -
 * one per zone, plus a trailing one for the zone-less children - so a partitioned
 * container's shape has nothing to do with its edge chain. Reading the chain
 * there is what made the seeded demo estate's `eu-west-1` come out as 29 layers,
 * 1245 x 2700 and comfortably inside the budget, while ELK really produced
 * 2920 x 4228: the estimate was 3.7x too small, and the container that most
 * needed packing was the one the rule waved through.
 */
import { PADDING, SPACING_BETWEEN_LAYERS } from './elk-options.js';

/** A box the estimator carries around. */
export interface Box {
  readonly width: number;
  readonly height: number;
}

/** One of a container's children, with the box it is expected to occupy. */
export interface SizedChild {
  readonly id: string;
  readonly box: Box;
}

/**
 * An edge as `layered` sees it inside one container: the two **direct children**
 * the edge's ends sit in. The ends themselves may be nested arbitrarily deep -
 * what puts the children in different layers is that the edge crosses between
 * them.
 */
export interface ChildEdge {
  readonly from: string;
  readonly to: string;
}

/**
 * Longest-path layer index per child, the layering `layered` computes before it
 * places anything. Cycle-safe and bounded: a cycle cannot relax further than the
 * child count, which is also the most layers a container can have.
 */
const layerIndices = (ids: readonly string[], edges: readonly ChildEdge[]): ReadonlyMap<string, number> => {
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  const last = Math.max(ids.length - 1, 0);
  for (let round = 0; round < ids.length; round += 1) {
    let moved = false;
    for (const edge of edges) {
      const from = layer.get(edge.from);
      const to = layer.get(edge.to);
      if (from === undefined || to === undefined || to > from) continue;
      const next = Math.min(from + 1, last);
      if (next === to) continue;
      layer.set(edge.to, next);
      moved = true;
    }
    if (!moved) break;
  }
  return layer;
};

/**
 * The children of each layer, in layer order. Partition indices win when the
 * container carries them, because ELK assigns those layers itself; otherwise the
 * layering is the longest path over the edges.
 */
const layersOf = (
  children: readonly SizedChild[],
  edges: readonly ChildEdge[],
  partitions: ReadonlyMap<string, number> | undefined,
): readonly (readonly Box[])[] => {
  const index =
    partitions ??
    layerIndices(
      children.map((child) => child.id),
      edges,
    );
  const byLayer = new Map<number, Box[]>();
  for (const child of children) {
    const at = index.get(child.id) ?? 0;
    byLayer.set(at, [...(byLayer.get(at) ?? []), child.box]);
  }
  return [...byLayer.entries()].sort((a, b) => a[0] - b[0]).map(([, boxes]) => boxes);
};

/**
 * The box `layered` gives a container: its layers side by side in the `RIGHT`
 * direction, each layer a stack of its own children.
 *
 * @param children the container's direct children, with their expected boxes
 * @param spacing the node-to-node spacing inside one layer, at this depth
 * @param edges the edges that cross between two of those children
 * @param partitions child id to partition index, when ELK partitions this container
 */
export const layeredBox = (
  children: readonly SizedChild[],
  spacing: number,
  edges: readonly ChildEdge[] = [],
  partitions?: ReadonlyMap<string, number>,
): Box => {
  const padWidth = PADDING.left + PADDING.right;
  const padHeight = PADDING.top + PADDING.bottom;
  if (children.length === 0) return { width: padWidth, height: padHeight };
  const layers = layersOf(children, edges, partitions);
  const width = layers.reduce((total, boxes) => total + Math.max(...boxes.map((b) => b.width)), 0);
  const height = Math.max(
    ...layers.map((boxes) => boxes.reduce((total, b) => total + b.height, 0) + spacing * Math.max(boxes.length - 1, 0)),
  );
  return {
    width: width + SPACING_BETWEEN_LAYERS * Math.max(layers.length - 1, 0) + padWidth,
    height: height + padHeight,
  };
};
