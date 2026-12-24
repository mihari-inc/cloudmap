// SPDX-License-Identifier: MIT

/**
 * The pin pass: how one hand placement survives the next layout.
 *
 * A user drags a node and the next scan has to put it back where they left it.
 * The obvious route - feed the placement back to ELK as seeded coordinates with
 * the full interactive option set - is measured and refused. `elk-options.ts`
 * says it in full: "Only the full interactive set (cycle breaking, layering,
 * crossing minimisation and node placement) actually reads the seeded `x`/`y`,
 * and it drifts: re-laying an unchanged graph out under it moves nodes and does
 * not converge." A pass that does not converge cannot honour a placement at all:
 * the node the user dropped comes back somewhere else on the next scan, and
 * somewhere else again on the one after. So `LayoutOptions.strongInteractive`
 * stays what it already is - an opt-in for hosts that want ELK's own reading of
 * seeded coordinates - and is NEVER how this engine honours hand placement
 * (ADR-18).
 *
 * What honours it instead runs AFTER ELK, on the unpinned graph, and moves only
 * what it must:
 *
 * - a pinned node goes back to its stored parent-relative box. Parent-relative is
 *   what the engine already stores: `PositionMap` and the layout cache speak that
 *   frame, so a pin is one entry of the map a host already has;
 * - its container grows around it, right and bottom only, so the drop point is
 *   inside the parent whatever the parent's own layout decided;
 * - only UNPINNED siblings are pushed out of the way, along +x because the graph
 *   flows RIGHT (`BASE_ROOT_OPTIONS`), so the shove follows the reading order;
 * - only edges incident to something that moved are re-routed, as the straight
 *   connector the per-container strategy already draws. Every other edge keeps
 *   the orthogonal route ELK computed, down to the object identity.
 *
 * ELK never sees a pin, so a pin cannot change the ELK input and the layout cache
 * key is unaffected: an estate hits the same cached layout whether it carries
 * pins or not, and the pins are applied on top of the hit. `pin.test.ts` asserts
 * that against `layoutCacheKey` itself rather than trusting the sentence.
 *
 * A pin is valid for exactly one `(viewId, parentId)` pair, because both change
 * what the stored box means: another view lays the same resource out among other
 * neighbours, and a reparented node's coordinates are relative to a different
 * origin. When either moves the pin is STALE - a recorded state the host can show
 * and the user can clear, never a deletion, because the node may well be
 * reparented back. For the same reason a pin whose node is not in the graph is
 * ABSENT, not dropped: a resource that vanishes for one scan and returns must
 * come back to the place its owner put it. Pins die of {@link prunePins} and age
 * alone.
 *
 * BLUEPRINTS NEED NO PIN PASS. A blueprint carries its own geometry and that
 * geometry is total - every node in it has an authored box, there is no engine
 * placement to override and nothing to reconcile - so nobody should wire one up
 * on that path.
 */
import type { Rect } from '../render/scene.js';
import { PADDING } from './elk-options.js';
import type { ElkEdge, ElkNode, ElkSection, LayoutPosition } from './types.js';

/** One hand placement: where a node was dropped, in which view, under which parent. */
export interface Pin {
  /** The view the drag happened in; a pin is meaningless in another one. */
  readonly viewId: string;
  /** Parent the node had when it was dropped; `null` for a root-level node. */
  readonly parentId: string | null;
  /** The dropped box, parent-relative - the same frame as one `PositionMap` entry. */
  readonly box: LayoutPosition;
  /** Epoch milliseconds of the drag; drives retention and settles pin-vs-pin collisions. */
  readonly pinnedAt: number;
}

/** `node id → pin`. A plain record, so it survives `structuredClone` and JSON like `PositionMap`. */
export type PinMap = Readonly<Record<string, Pin>>;

/** What this run did with a pin: honoured it, recorded it as no longer meaning anything, or parked it. */
export type PinStatus = 'applied' | 'stale' | 'absent';

/** `node id → status`, for every pin the host holds. */
export type PinStatusMap = Readonly<Record<string, PinStatus>>;

/** Arguments of {@link pin} and {@link pinStatuses}. */
export interface PinOptions {
  /** View the graph was laid out for; a pin of another view is stale. Defaults to `''`. */
  readonly viewId?: string;
  /** Free space kept between boxes when something is pushed (default {@link PIN_GUTTER}). */
  readonly gutter?: number;
}

/** Arguments of {@link prunePins}. */
export interface PrunePinsOptions {
  readonly now: number;
  readonly retentionMs?: number;
}

/**
 * Space left between two boxes the pass separates. The tightest spacing ELK is
 * given is 24 (`SPACING_BY_DEPTH`), so a smaller gutter than the container
 * padding would read as a collision next to the boxes ELK placed itself.
 */
export const PIN_GUTTER = 16;

/**
 * How long a pin outlives the node it names. Long enough that an estate scanned
 * daily keeps its placements across a month of a resource being absent, short
 * enough that a store does not grow for ever on churn.
 */
export const PIN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const EPS = 1e-6;

const round2 = (value: number): number => Math.round(value * 100) / 100;

const rectOf = (node: ElkNode): Rect => ({ x: node.x ?? 0, y: node.y ?? 0, w: node.width ?? 0, h: node.height ?? 0 });

const sameRect = (a: Rect, b: Rect): boolean =>
  Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS && Math.abs(a.w - b.w) < EPS && Math.abs(a.h - b.h) < EPS;

/** `true` when the two boxes keep at least `gutter` of free space on one axis. */
const isClear = (a: Rect, b: Rect, gutter: number): boolean =>
  a.x - (b.x + b.w) >= gutter - EPS ||
  b.x - (a.x + a.w) >= gutter - EPS ||
  a.y - (b.y + b.h) >= gutter - EPS ||
  b.y - (a.y + a.h) >= gutter - EPS;

/**
 * `box` shoved right until it clears everything already placed. Each round jumps
 * past the furthest right edge that still blocks, so it passes each blocker at
 * most once and terminates; the resulting gap is exactly `gutter`, which the next
 * run of the pass reads as clear - that is what makes the pass idempotent.
 */
const pushRight = (box: Rect, placed: readonly Rect[], gutter: number): Rect => {
  let current = box;
  for (let round = 0; round <= placed.length; round += 1) {
    const blockers = placed.filter((other) => !isClear(current, other, gutter));
    if (blockers.length === 0) return current;
    current = { ...current, x: round2(Math.max(...blockers.map((other) => other.x + other.w)) + gutter) };
  }
  return current;
};

/** One child of a level, with the box it asks for and how strong a claim it has. */
interface Claim {
  readonly node: ElkNode;
  readonly rect: Rect;
  /** 0 = pinned, 1 = grown by the pass, 2 = wherever ELK left it. */
  readonly rank: number;
  readonly pinnedAt: number;
}

/** Pinned first (most recent drag wins the spot), then the grown, then the rest, left to right. */
const byClaim = (a: Claim, b: Claim): number =>
  a.rank - b.rank ||
  (a.rank === 0 ? b.pinnedAt - a.pinnedAt : a.rect.x - b.rect.x || a.rect.y - b.rect.y) ||
  a.node.id.localeCompare(b.node.id);

/** Final box of every child of one level: claims honoured in order, each cleared of the ones before it. */
const sweep = (claims: readonly Claim[], gutter: number): ReadonlyMap<string, Rect> => {
  const placed: Rect[] = [];
  const boxes = new Map<string, Rect>();
  for (const claim of [...claims].sort(byClaim)) {
    const box = pushRight(claim.rect, placed, gutter);
    placed.push(box);
    boxes.set(claim.node.id, box);
  }
  return boxes;
};

/** What the recursive placement carries down the tree. */
interface PinContext {
  readonly honoured: ReadonlyMap<string, Pin>;
  readonly gutter: number;
}

/**
 * The level's children, placed. Returns `node` itself when nothing below it
 * moved, so an unchanged subtree keeps its identity and a second pass over an
 * already-pinned graph allocates nothing.
 */
const placeChildren = (node: ElkNode, isRoot: boolean, context: PinContext): ElkNode => {
  const children = node.children ?? [];
  if (children.length === 0) return node;
  const laid = children.map((child) => placeChildren(child, false, context));
  const origin = isRoot ? { x: 0, y: 0 } : { x: PADDING.left, y: PADDING.top };
  const claims = children.map((child, index): Claim => {
    const next = laid[index] as ElkNode;
    const rect = rectOf(next);
    const held = context.honoured.get(child.id);
    if (held !== undefined) {
      // The drag recorded WHERE, not how big: the stored size belongs to the run
      // it was taken from and would clip a container whose content has grown since.
      const x = round2(Math.max(held.box.x, origin.x));
      const y = round2(Math.max(held.box.y, origin.y));
      return { node: next, rect: { ...rect, x, y }, rank: 0, pinnedAt: held.pinnedAt };
    }
    const grew = rect.w > (child.width ?? 0) + EPS || rect.h > (child.height ?? 0) + EPS;
    return { node: next, rect, rank: grew ? 1 : 2, pinnedAt: 0 };
  });
  // Nothing is anchored here, so nothing may be pushed: ELK's own spacing stands,
  // gutter and all, and a level with no pin under it comes back untouched.
  const anchored = claims.some((claim) => claim.rank !== 2);
  const boxes = anchored ? sweep(claims, context.gutter) : new Map(claims.map((claim) => [claim.node.id, claim.rect]));
  const next = children.map((child, index) => {
    const box = boxes.get(child.id) as Rect;
    const moved = Math.abs((child.x ?? 0) - box.x) >= EPS || Math.abs((child.y ?? 0) - box.y) >= EPS;
    return !moved && laid[index] === child ? child : { ...(laid[index] as ElkNode), x: box.x, y: box.y };
  });
  const width = Math.max(node.width ?? 0, ...[...boxes.values()].map((box) => box.x + box.w + (isRoot ? 0 : PADDING.right)));
  const height = Math.max(node.height ?? 0, ...[...boxes.values()].map((box) => box.y + box.h + (isRoot ? 0 : PADDING.bottom)));
  const still = next.every((child, index) => child === children[index]) && width === (node.width ?? 0) && height === (node.height ?? 0);
  return still ? node : { ...node, children: next, width, height };
};

/** Absolute box of every node, the root included - the frame edges are re-routed in. */
const absoluteRects = (node: ElkNode, originX = 0, originY = 0, into = new Map<string, Rect>()): ReadonlyMap<string, Rect> => {
  const x = originX + (node.x ?? 0);
  const y = originY + (node.y ?? 0);
  into.set(node.id, { x, y, w: node.width ?? 0, h: node.height ?? 0 });
  for (const child of node.children ?? []) absoluteRects(child, x, y, into);
  return into;
};

/** Where the centre line of `box` towards `towards` crosses `box`'s border. */
const borderPoint = (box: Rect, towards: Rect): { readonly x: number; readonly y: number } => {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = towards.x + towards.w / 2 - cx;
  const dy = towards.y + towards.h / 2 - cy;
  if (Math.abs(dx) < EPS && Math.abs(dy) < EPS) return { x: round2(cx), y: round2(cy) };
  const scale = Math.min(
    Math.abs(dx) < EPS ? Number.POSITIVE_INFINITY : box.w / 2 / Math.abs(dx),
    Math.abs(dy) < EPS ? Number.POSITIVE_INFINITY : box.h / 2 / Math.abs(dy),
  );
  return { x: round2(cx + dx * scale), y: round2(cy + dy * scale) };
};

/**
 * The edge, re-routed only if one of its endpoints moved. The orthogonal route
 * ELK computed is worth keeping wherever it is still true, so an untouched edge
 * comes back as the very same object; a touched one becomes the straight
 * connector `passes.ts` already emits for an edge no pass could route.
 */
const rerouteEdge = (edge: ElkEdge, before: ReadonlyMap<string, Rect>, after: ReadonlyMap<string, Rect>, origin: Rect): ElkEdge => {
  const source = edge.sources[0];
  const target = edge.targets[0];
  if (source === undefined || target === undefined) return edge;
  const from = after.get(source);
  const to = after.get(target);
  const wasFrom = before.get(source);
  const wasTo = before.get(target);
  if (from === undefined || to === undefined || wasFrom === undefined || wasTo === undefined) return edge;
  if (sameRect(from, wasFrom) && sameRect(to, wasTo)) return edge;
  const start = borderPoint(from, to);
  const end = borderPoint(to, from);
  const section: ElkSection = {
    startPoint: { x: round2(start.x - origin.x), y: round2(start.y - origin.y) },
    endPoint: { x: round2(end.x - origin.x), y: round2(end.y - origin.y) },
  };
  return { ...edge, sections: [section] };
};

/** The tree with every incident edge re-routed; unchanged subtrees keep their identity. */
const rerouteTree = (node: ElkNode, before: ReadonlyMap<string, Rect>, after: ReadonlyMap<string, Rect>): ElkNode => {
  const children = (node.children ?? []).map((child) => rerouteTree(child, before, after));
  const origin = after.get(node.id) ?? { x: 0, y: 0, w: 0, h: 0 };
  const edges = (node.edges ?? []).map((edge) => rerouteEdge(edge, before, after, origin));
  const same =
    children.every((child, index) => child === (node.children ?? [])[index]) &&
    edges.every((edge, index) => edge === (node.edges ?? [])[index]);
  if (same) return node;
  return {
    ...node,
    ...(node.children === undefined ? {} : { children }),
    ...(node.edges === undefined ? {} : { edges }),
  };
};

/** `node id → parent id` for every node but the root, whose children map to `null`. */
const parentsOf = (node: ElkNode, parentId: string | null = null, into = new Map<string, string | null>()): ReadonlyMap<string, string | null> => {
  for (const child of node.children ?? []) {
    into.set(child.id, parentId);
    parentsOf(child, child.id, into);
  }
  return into;
};

const statusOf = (held: Pin, id: string, parents: ReadonlyMap<string, string | null>, viewId: string): PinStatus => {
  if (!parents.has(id)) return 'absent';
  return held.viewId === viewId && held.parentId === (parents.get(id) ?? null) ? 'applied' : 'stale';
};

/**
 * What this run would do with each pin the host holds. The host shows it: a stale
 * pin is worth a "this placement no longer applies" affordance, an absent one is
 * worth nothing at all until its node comes back.
 */
export const pinStatuses = (graph: ElkNode, pins: PinMap, options: PinOptions = {}): PinStatusMap => {
  const viewId = options.viewId ?? '';
  const parents = parentsOf(graph);
  return Object.fromEntries(Object.entries(pins).map(([id, held]) => [id, statusOf(held, id, parents, viewId)]));
};

/**
 * The laid-out graph with every applicable pin honoured.
 *
 * Runs after the engine, never instead of it: ELK lays the graph out knowing
 * nothing of the pins, and this pass moves the pinned nodes back, grows what has
 * to contain them, pushes the unpinned out of the way and re-routes what it
 * moved. Given no applicable pin it gives the input straight back, by reference.
 */
export const pin = (graph: ElkNode, pins: PinMap, options: PinOptions = {}): ElkNode => {
  const viewId = options.viewId ?? '';
  const parents = parentsOf(graph);
  const honoured = new Map(
    Object.entries(pins).filter(([id, held]) => statusOf(held, id, parents, viewId) === 'applied'),
  );
  if (honoured.size === 0) return graph;
  const placed = placeChildren(graph, true, { honoured, gutter: options.gutter ?? PIN_GUTTER });
  if (placed === graph) return graph;
  return rerouteTree(placed, absoluteRects(graph), absoluteRects(placed));
};

/**
 * The pins still worth keeping. Age is the ONLY thing that drops a pin: a node
 * missing from one scan keeps its placement, because the next scan may well bring
 * it back and the user's drag is more durable than one collection.
 */
export const prunePins = (pins: PinMap, options: PrunePinsOptions): PinMap => {
  const retentionMs = options.retentionMs ?? PIN_RETENTION_MS;
  const kept = Object.entries(pins).filter(([, held]) => options.now - held.pinnedAt <= retentionMs);
  return kept.length === Object.keys(pins).length ? pins : Object.fromEntries(kept);
};
