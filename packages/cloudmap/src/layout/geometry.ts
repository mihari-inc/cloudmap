// SPDX-License-Identifier: MIT

/**
 * Coordinate plumbing between ELK and the scene.
 *
 * ELK writes every `x`/`y` relative to the containing node, and an edge's section
 * points relative to the node the edge is declared on. The scene wants absolute
 * coordinates. {@link flattenElk} does that conversion once; {@link offsetGeometry}
 * shifts a whole sub-result, which is how the multi-pass strategies compose
 * separately laid-out containers into one picture.
 */
import type { Rect } from '../render/scene.js';
import type { ElkEdge, ElkNode, ElkSection, LayoutPlan, LayoutPosition, PlanNode, PositionMap } from './types.js';

/** A point of a routed edge. */
export type Point = readonly [number, number];

/** Absolute geometry of one layout: node rectangles and edge polylines. */
export interface Geometry {
  readonly rects: ReadonlyMap<string, Rect>;
  readonly routes: ReadonlyMap<string, readonly Point[]>;
}

/** The empty geometry. */
export const EMPTY_GEOMETRY: Geometry = Object.freeze({ rects: new Map(), routes: new Map() });

const roundTo = (value: number): number => Math.round(value * 100) / 100;

const collectEdges = (node: ElkNode, originX: number, originY: number, routes: Map<string, readonly Point[]>): void => {
  for (const edge of node.edges ?? []) {
    const points = (edge.sections ?? []).flatMap((section) => [
      [section.startPoint.x, section.startPoint.y] as Point,
      ...(section.bendPoints ?? []).map((p) => [p.x, p.y] as Point),
      [section.endPoint.x, section.endPoint.y] as Point,
    ]);
    if (points.length >= 2) {
      routes.set(edge.id, points.map(([x, y]) => [roundTo(x + originX), roundTo(y + originY)] as Point));
    }
  }
};

/**
 * Absolute rectangles and edge polylines of a laid-out ELK graph. `origin` shifts
 * the whole result, so a sub-pass can be placed inside its parent.
 */
export const flattenElk = (root: ElkNode, origin: { readonly x: number; readonly y: number } = { x: 0, y: 0 }): Geometry => {
  const rects = new Map<string, Rect>();
  const routes = new Map<string, readonly Point[]>();
  const walk = (node: ElkNode, parentX: number, parentY: number): void => {
    const x = roundTo(parentX + (node.x ?? 0));
    const y = roundTo(parentY + (node.y ?? 0));
    rects.set(node.id, { x, y, w: roundTo(node.width ?? 0), h: roundTo(node.height ?? 0) });
    collectEdges(node, x, y, routes);
    for (const child of node.children ?? []) walk(child, x, y);
  };
  collectEdges(root, origin.x, origin.y, routes);
  for (const child of root.children ?? []) walk(child, origin.x, origin.y);
  return { rects, routes };
};

/** One routed polyline as the single ELK section it came from: the ends, and the bends between them. */
const sectionOf = (points: readonly Point[]): ElkSection => {
  const start = points[0] as Point;
  const end = points[points.length - 1] as Point;
  const bendPoints = points.slice(1, -1).map(([x, y]) => ({ x, y }));
  return {
    startPoint: { x: start[0], y: start[1] },
    endPoint: { x: end[0], y: end[1] },
    ...(bendPoints.length === 0 ? {} : { bendPoints }),
  };
};

/**
 * The inverse of {@link flattenElk}: the ELK tree a run's absolute geometry
 * describes, parent-relative again.
 *
 * It exists for the post-layout pin pass. `pin.ts` reads and returns the shape ELK
 * hands back - a tree of parent-relative boxes with sections on the declaring node -
 * while the rest of the pipeline carries the flattened {@link Geometry}, so the
 * pipeline rebuilds that shape for the length of the pass and flattens the result
 * straight back. The round trip is faithful: both directions round to the same two
 * decimals, so `flattenElk(toElkTree(plan, g))` reproduces `g`.
 *
 * TWO DELIBERATE SIMPLIFICATIONS, neither of which survives the round trip badly:
 *
 * - every edge is declared on the ROOT, with the absolute points it already has.
 *   ELK declares an edge on the lowest common ancestor of its endpoints, but nothing
 *   downstream reads that placement - only the points, and `flattenElk` shifts them by
 *   the declaring node's origin, which for the root is zero;
 * - an edge the run did not route is left out, exactly as it is absent from `routes`.
 *   Those are the cross-container edges of a per-container pass, and `build-scene.ts`
 *   draws them straight from whatever boxes the pass ends up with.
 *
 * A node with no rect is dropped with its whole subtree, the same rule `build-scene.ts`
 * draws by, so the tree holds exactly what the scene will.
 */
export const toElkTree = (plan: LayoutPlan, geometry: Geometry, rootId = 'root'): ElkNode => {
  const childrenOf = new Map<string | null, PlanNode[]>();
  for (const node of plan.nodes) childrenOf.set(node.parentId, [...(childrenOf.get(node.parentId) ?? []), node]);

  const build = (node: PlanNode, rect: Rect, parent: Rect): ElkNode => {
    const children = (childrenOf.get(node.id) ?? []).flatMap((child) => {
      const childRect = geometry.rects.get(child.id);
      return childRect === undefined ? [] : [build(child, childRect, rect)];
    });
    return {
      id: node.id,
      x: roundTo(rect.x - parent.x),
      y: roundTo(rect.y - parent.y),
      width: rect.w,
      height: rect.h,
      ...(children.length === 0 ? {} : { children }),
    };
  };

  const origin: Rect = { x: 0, y: 0, w: 0, h: 0 };
  const children = (childrenOf.get(null) ?? []).flatMap((node) => {
    const rect = geometry.rects.get(node.id);
    return rect === undefined ? [] : [build(node, rect, origin)];
  });
  const edges = plan.edges.flatMap((edge): readonly ElkEdge[] => {
    const points = geometry.routes.get(edge.id);
    return points === undefined || points.length < 2 ? [] : [{ id: edge.id, sources: [edge.from], targets: [edge.to], sections: [sectionOf(points)] }];
  });
  return { id: rootId, children, edges };
};

/** A copy of `geometry` shifted by `dx`/`dy`. Neither input is modified. */
export const offsetGeometry = (geometry: Geometry, dx: number, dy: number): Geometry => ({
  rects: new Map([...geometry.rects].map(([id, r]) => [id, { x: roundTo(r.x + dx), y: roundTo(r.y + dy), w: r.w, h: r.h }])),
  routes: new Map([...geometry.routes].map(([id, points]) => [id, points.map(([x, y]) => [roundTo(x + dx), roundTo(y + dy)] as Point)])),
});

/** Merges geometries; later entries win on a key collision. */
export const mergeGeometry = (...parts: readonly Geometry[]): Geometry => ({
  rects: new Map(parts.flatMap((p) => [...p.rects])),
  routes: new Map(parts.flatMap((p) => [...p.routes])),
});

/**
 * Parent-relative boxes, the shape the cache stores and `previousPositions`
 * expects. Roots keep their absolute position.
 */
export const toPositionMap = (rects: ReadonlyMap<string, Rect>, parentOf: ReadonlyMap<string, string | null>): PositionMap => {
  const entries = [...rects].map(([id, rect]): readonly [string, LayoutPosition] => {
    const parentId = parentOf.get(id) ?? null;
    const parent = parentId === null ? undefined : rects.get(parentId);
    return [
      id,
      {
        x: roundTo(rect.x - (parent?.x ?? 0)),
        y: roundTo(rect.y - (parent?.y ?? 0)),
        width: rect.w,
        height: rect.h,
      },
    ];
  });
  return Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));
};
