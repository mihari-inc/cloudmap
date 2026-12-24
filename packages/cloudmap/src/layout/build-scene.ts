// SPDX-License-Identifier: MIT

/**
 * Last stage of the pipeline: plan + absolute geometry become a {@link SceneGraph}.
 *
 * The scene carries semantic roles only - kind, status, confidence, icon id - and
 * never a colour. Three things are decided here: the drawing order (containers
 * before their children, so a renderer can paint in list order), the fallback for
 * an edge ELK could not route (a straight two-point connector), and the
 * availability-zone bands, which are the bounding box of each partition's children
 * inside its container.
 */
import type { Rect, SceneEdge, SceneGraph, SceneNode } from '../render/scene.js';
import { sceneBounds } from '../render/scene.js';
import type { Projection } from '../model/view.js';
import { bandChildrenOf, honestBands } from './bands.js';
import type { Geometry, Point } from './geometry.js';
import type { LayoutPlan, PlanNode } from './types.js';

export { BAND_LABEL_GUTTER, BAND_PADDING } from './bands.js';

/** Options of {@link buildScene}. */
export interface BuildSceneOptions {
  readonly projection?: Projection;
  /** Containers whose children were partitioned by zone; only these get bands. */
  readonly partitionedContainers?: readonly string[];
}

/** What {@link buildScene} produced beyond the scene itself. */
export interface BuiltScene {
  readonly scene: SceneGraph;
  /** Edges drawn as straight connectors because the engine routed none. */
  readonly straightEdges: number;
}

const centreOf = (rect: Rect): Point => [rect.x + rect.w / 2, rect.y + rect.h / 2];

const depthIndex = (nodes: readonly PlanNode[]): ReadonlyMap<string, number> => {
  const parentOf = new Map(nodes.map((n) => [n.id, n.parentId]));
  const depths = new Map<string, number>();
  for (const node of nodes) {
    const chain: string[] = [];
    let cursor: string | null = node.id;
    while (cursor !== null && !depths.has(cursor) && !chain.includes(cursor)) {
      chain.push(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    const base = cursor === null ? -1 : (depths.get(cursor) ?? -1);
    chain.reverse().forEach((id, index) => depths.set(id, base + 1 + index));
  }
  return depths;
};

/** Nodes whose rect is known and whose ancestors are all drawable. */
const drawableNodes = (plan: LayoutPlan, rects: ReadonlyMap<string, Rect>): readonly PlanNode[] => {
  const byId = new Map(plan.nodes.map((n) => [n.id, n]));
  const drawable = (node: PlanNode, seen: ReadonlySet<string>): boolean => {
    if (!rects.has(node.id) || seen.has(node.id)) return false;
    const parent = node.parentId === null ? undefined : byId.get(node.parentId);
    return parent === undefined ? node.parentId === null : drawable(parent, new Set([...seen, node.id]));
  };
  return plan.nodes.filter((node) => drawable(node, new Set()));
};

const sceneNodeOf = (node: PlanNode, rect: Rect, depth: number): SceneNode => ({
  id: node.id,
  kind: node.kind,
  rect,
  depth,
  parentId: node.parentId,
  icon: node.icon,
  label: node.label,
  badges: node.badges,
  ...(node.summary === undefined ? {} : { summary: node.summary }),
  ...(node.status === undefined ? {} : { status: node.status }),
  ...(node.instanceOf === undefined ? {} : { instanceOf: node.instanceOf }),
  // ADR-15 reaches the renderers here. `group.ts` derived it from
  // `provenance.source === 'manual'` - the value `../protocol/ingest-guard.ts`
  // refuses on the wire - and `isDrawnNode` is what the SVG writer branches on.
  // Absent stays absent: the observed case emits no attribute at all.
  ...(node.origin === undefined ? {} : { origin: node.origin }),
});

/**
 * One band per zone per partitioned container, sorted by container then zone -
 * minus the containers whose bands would lie about which zone a child is in.
 */
const sceneBandsOf = (nodes: readonly SceneNode[], plan: LayoutPlan, containers: readonly string[]) => {
  const rectOf = new Map(nodes.map((n) => [n.id, n.rect]));
  return honestBands(bandChildrenOf(plan.nodes, rectOf, containers), rectOf, containers);
};

/** Builds the drawable scene from a plan and the absolute geometry of a layout. */
export const buildScene = (plan: LayoutPlan, geometry: Geometry, options: BuildSceneOptions = {}): BuiltScene => {
  const depths = depthIndex(plan.nodes);
  const drawable = drawableNodes(plan, geometry.rects);
  const nodes = drawable
    .map((node) => sceneNodeOf(node, geometry.rects.get(node.id) ?? { x: 0, y: 0, w: 0, h: 0 }, depths.get(node.id) ?? 0))
    .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));

  const rectOf = new Map(nodes.map((n) => [n.id, n.rect]));
  let straightEdges = 0;
  const edges: SceneEdge[] = plan.edges.flatMap((edge) => {
    const from = rectOf.get(edge.from);
    const to = rectOf.get(edge.to);
    if (from === undefined || to === undefined) return [];
    const routed = geometry.routes.get(edge.id);
    if (routed === undefined) straightEdges += 1;
    return [
      {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        points: routed ?? [centreOf(from), centreOf(to)],
        confidence: edge.confidence,
      },
    ];
  });

  return {
    scene: {
      nodes,
      edges,
      bands: sceneBandsOf(nodes, plan, options.partitionedContainers ?? []),
      bounds: sceneBounds(nodes),
      projection: options.projection ?? '2d',
    },
    straightEdges,
  };
};
