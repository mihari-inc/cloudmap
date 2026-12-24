// SPDX-License-Identifier: MIT

/**
 * SceneGraph: the layout output every renderer consumes. It carries semantic
 * roles only (kind, status, confidence, icon id) — never colours; colours resolve
 * in the renderer/CSS of the host.
 */
import type { Kind } from '../model/kinds.js';
import type { Confidence, RelType } from '../model/relationship.js';
import type { Badge, NodeStatus, Projection } from '../model/view.js';

/**
 * Icon reference as a `<prefix>:<name>` id: `lu:` Lucide, `cb:` Carbon, `k8s:` Kubernetes,
 * `iso:` isometric tile, `aws:`/`azure:`/`gcp:` vendor sets when installed.
 */
export type IconRef = string;

/**
 * Where a box came from (ADR-15): an agent OBSERVED it, or a human ASSERTED it.
 * Absent means observed — the only shape a discovery pipeline produces.
 */
export type NodeOrigin = 'observed' | 'drawn';

/** Axis-aligned rectangle in layout units. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** One drawn node — a resource, a virtual group or a summary. */
export interface SceneNode {
  /** Resource id, or `<resourceId>@<groupId>` for a multi-membership instance. */
  readonly id: string;
  readonly kind: Kind;
  readonly rect: Rect;
  /** Containment depth, 0 = root. */
  readonly depth: number;
  readonly parentId: string | null;
  readonly icon: IconRef;
  readonly label: string;
  readonly badges: readonly Badge[];
  /** Present when this node collapses many leaves of one kind. */
  readonly summary?: { readonly of: Kind; readonly count: number };
  readonly status?: NodeStatus;
  /** Resource id when this node is one of several drawings of the same resource. */
  readonly instanceOf?: string;
  /** `'drawn'` when a human added this node by hand; absent or `'observed'` otherwise. */
  readonly origin?: NodeOrigin;
}

/** A routed edge. */
export interface SceneEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: RelType;
  readonly points: ReadonlyArray<readonly [number, number]>;
  readonly confidence: Confidence;
}

/** An availability-zone band drawn inside a container. */
export interface SceneBand {
  readonly containerId: string;
  readonly zone: string;
  readonly rect: Rect;
}

/** The complete drawable scene. */
export interface SceneGraph {
  readonly nodes: readonly SceneNode[];
  readonly edges: readonly SceneEdge[];
  readonly bands: readonly SceneBand[];
  readonly bounds: Rect;
  readonly projection: Projection;
}

/** The empty rectangle. */
export const EMPTY_RECT: Rect = Object.freeze({ x: 0, y: 0, w: 0, h: 0 });

/** A scene with nothing in it. */
export const emptyScene = (projection: Projection = '2d'): SceneGraph => ({
  nodes: [],
  edges: [],
  bands: [],
  bounds: EMPTY_RECT,
  projection,
});

/** Smallest rectangle containing both inputs. */
export const unionRect = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Bounding rectangle of a node list ({@link EMPTY_RECT} when empty). */
export const sceneBounds = (nodes: readonly SceneNode[]): Rect => {
  const [first, ...rest] = nodes;
  return first === undefined ? EMPTY_RECT : rest.reduce((acc, n) => unionRect(acc, n.rect), first.rect);
};

/**
 * Bounding rectangle of everything a renderer draws: node rects, availability-zone
 * bands and every routed edge point.
 *
 * {@link sceneBounds} covers the nodes alone, and an ELK route regularly leaves
 * the node hull — a fit-to-view or a small export padding would then clip it.
 */
export const sceneBoundsOf = (scene: SceneGraph): Rect => {
  const points = scene.edges.flatMap((edge) => edge.points.map(([x, y]) => ({ x, y, w: 0, h: 0 })));
  const rects: readonly Rect[] = [...scene.nodes.map((n) => n.rect), ...scene.bands.map((b) => b.rect), ...points];
  const [first, ...rest] = rects;
  return first === undefined ? EMPTY_RECT : rest.reduce(unionRect, first);
};

/**
 * Whether a node is an assertion rather than an observation.
 *
 * The renderers branch on this, never on a heuristic over the id or the kind: a
 * drawn node's id is minted through the engine's own `resourceId()` and is
 * shape-identical to an observed one on purpose (see `../manual/ops.ts`).
 */
export const isDrawnNode = (node: SceneNode): boolean => node.origin === 'drawn';

/** The resource a node draws (`instanceOf` for multi-membership instances). */
export const resourceIdOf = (node: SceneNode): string => node.instanceOf ?? node.id;

/** Nodes indexed by id. */
export const sceneNodeById = (scene: SceneGraph): ReadonlyMap<string, SceneNode> =>
  new Map(scene.nodes.map((n) => [n.id, n]));

/** Direct children of a container (`null` for roots), in scene order. */
export const childrenOf = (scene: SceneGraph, parentId: string | null): readonly SceneNode[] =>
  scene.nodes.filter((n) => n.parentId === parentId);
