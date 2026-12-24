// SPDX-License-Identifier: MIT

/**
 * Overlay arcs: host-computed links between two resources (an observed call in
 * the services map, a declared dependency), painted as one quadratic curve from
 * the centre of the source drawing to the centre of each drawing of the target.
 * The arc carries the link's provenance — kind, source, confidence, weight — as
 * data attributes and a `<title>`, so an inspector can explain why it is there.
 */
import type { OverlayCell } from '../model/view.js';
import { sanitizeLabel } from '../render/escape.js';
import type { Rect } from '../render/scene.js';
import { SVG_NAMESPACE } from '../render/svg.js';
import { COLOR_TOKENS, token } from '../render/tokens.js';

/** Class of one painted arc. */
export const OVERLAY_ARC_CLASS = 'cm-overlay-arc';
/** Code points kept of an arc attribute. */
export const ARC_ATTRIBUTE_MAX = 64;

/** One arc of a cell. */
export type OverlayArc = NonNullable<OverlayCell['arcs']>[number];

const MIN_WEIGHT = 1;
const MAX_WEIGHT = 4;
const DEFAULT_WEIGHT = 1.5;
/** Bulge of the curve, as a fraction of the chord. */
const BULGE = 0.2;

/** Two decimals at most, no `-0`. */
const num = (value: number): string => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const centreOf = (rect: Rect): readonly [number, number] => [rect.x + rect.w / 2, rect.y + rect.h / 2];

/** `M from Q control to`: the control point sits off the chord's midpoint, to its left. */
const arcPath = (from: Rect, to: Rect): string => {
  const [x1, y1] = centreOf(from);
  const [x2, y2] = centreOf(to);
  const cx = (x1 + x2) / 2 - (y2 - y1) * BULGE;
  const cy = (y1 + y2) / 2 + (x2 - x1) * BULGE;
  return `M ${num(x1)} ${num(y1)} Q ${num(cx)} ${num(cy)} ${num(x2)} ${num(y2)}`;
};

const strokeToken = (confidence: string | undefined): string => {
  const name = `edge-${confidence ?? 'inferred'}`;
  return token(name in COLOR_TOKENS ? name : 'edge-inferred');
};

const weightOf = (weight: number | undefined): number =>
  weight === undefined || !Number.isFinite(weight) ? DEFAULT_WEIGHT : Math.min(Math.max(weight, MIN_WEIGHT), MAX_WEIGHT);

const clean = (value: string): string => sanitizeLabel(value, ARC_ATTRIBUTE_MAX);

/** What the arc is, where it comes from and how sure the host is. */
const explain = (arc: OverlayArc): string => [arc.kind, arc.source, arc.confidence].flatMap((part) => (part === undefined ? [] : [clean(part)])).join(' · ');

/** Paints one arc from `from` to `to`; `id` is the stable DOM id of the element. */
const paintArc = (doc: Document, id: string, resourceId: string, arc: OverlayArc, from: Rect, to: Rect): SVGPathElement => {
  const path = doc.createElementNS(SVG_NAMESPACE, 'path');
  path.id = id;
  path.setAttribute('class', OVERLAY_ARC_CLASS);
  path.setAttribute('data-from', resourceId);
  path.setAttribute('data-to', arc.to);
  path.setAttribute('data-kind', clean(arc.kind));
  if (arc.source !== undefined) path.setAttribute('data-source', clean(arc.source));
  if (arc.confidence !== undefined) path.setAttribute('data-confidence', clean(arc.confidence));
  if (arc.weight !== undefined) path.setAttribute('data-weight', num(arc.weight));
  path.setAttribute('d', arcPath(from, to));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', strokeToken(arc.confidence));
  path.setAttribute('stroke-width', num(weightOf(arc.weight)));
  path.setAttribute('marker-end', `url(#cm-arrow-${arc.confidence ?? 'inferred'})`);
  path.setAttribute('pointer-events', 'none');
  const title = doc.createElementNS(SVG_NAMESPACE, 'title');
  title.textContent = explain(arc);
  path.append(title);
  return path;
};

/**
 * Every arc of one cell drawing: one path per drawing of each target; a target
 * that is not drawn paints nothing.
 *
 * @param doc - Document the paths are created in.
 * @param cellId - DOM id of the cell group; arcs are `<cellId>-arc-<i>-<j>`.
 * @param resourceId - The resource the cell draws.
 * @param arcs - The cell's arcs.
 * @param from - Rectangle of this drawing of the resource.
 * @param rectsOf - Where a resource is drawn.
 */
export const paintArcs = (
  doc: Document,
  cellId: string,
  resourceId: string,
  arcs: readonly OverlayArc[],
  from: Rect,
  rectsOf: (resourceId: string) => readonly Rect[],
): readonly SVGPathElement[] =>
  arcs.flatMap((arc, arcIndex) =>
    rectsOf(arc.to).map((to, targetIndex) => paintArc(doc, `${cellId}-arc-${String(arcIndex)}-${String(targetIndex)}`, resourceId, arc, from, to)),
  );
