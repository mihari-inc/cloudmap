// SPDX-License-Identifier: MIT

/**
 * The overlay layer: host-computed badges, pins and arcs painted by resource id,
 * inside the empty `<g data-layer="overlay">` the SVG serializer leaves at the end
 * of the scene. Overlays never touch layout — a cell is drawn from the geometry
 * the node already has — so switching overlays cannot move anything.
 *
 * Every string is host input: labels go through `sanitizeLabel` and `textContent`,
 * data attributes through `sanitizeLabel`, and a `href` is only applied when it is
 * a same-origin path or a fragment. Every painted element has a stable DOM id
 * (`cm-ov-<kind>-<resource>-<drawing>[-pin-<i>|-arc-<i>-<j>]`) so a test or an
 * inspector can find it, and `source` / `confidence` travel into `data-*` so the
 * inspector can explain where a mark comes from.
 */
import type { Badge, OverlayCell, Pin } from '../model/view.js';
import type { Rect } from '../render/scene.js';
import { sanitizeLabel } from '../render/escape.js';
import { COLOR_TOKENS, SVG_NAMESPACE } from '../render/svg.js';
import { safeHref } from './dom.js';
import { paintArcs } from './overlay-arcs.js';

export { OVERLAY_ARC_CLASS } from './overlay-arcs.js';
export type { OverlayArc } from './overlay-arcs.js';

/** Attribute carrying the overlay a painted element belongs to. */
export const OVERLAY_KIND_ATTRIBUTE = 'data-overlay-kind';
/** Class of the group holding one resource's overlay. */
export const OVERLAY_CELL_CLASS = 'cm-overlay-cell';
/** Class of one painted badge. */
export const OVERLAY_BADGE_CLASS = 'cm-overlay-badge';
/** Class of one painted pin. */
export const OVERLAY_PIN_CLASS = 'cm-overlay-pin';
/** Code points kept of an overlay label. */
export const OVERLAY_LABEL_MAX = 64;

const BADGE_HEIGHT = 16;
const BADGE_CHAR_WIDTH = 6;
const BADGE_GAP = 4;
const PIN_RADIUS = 7;
const PIN_GAP = 22;

const token = (name: string): string => `var(--cm-${name}, ${COLOR_TOKENS[name] ?? '#000000'})`;

const severityToken = (severity: Badge['severity']): string =>
  severity === undefined || severity === 'info' ? token('badge') : token(`signal-${severity}`);

/**
 * Text colour on a pill of that severity. `text` on `signal-ok` measures 1.64:1
 * and on `signal-degraded` 1.68:1 — below the 4.5:1 AA floor at 9 px — so a
 * signal pill carries the near-black `text-on-signal` instead (9.39:1 / 9.19:1).
 */
const severityTextToken = (severity: Badge['severity']): string =>
  severity === undefined || severity === 'info' ? token('text') : token('text-on-signal');

const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);

const badgeText = (badge: Badge): string => badge.label ?? (badge.count === undefined ? badge.kind : String(badge.count));

/** Sets a data attribute from a host string, or nothing when the host gave none. */
const dataAttr = (element: Element, name: string, value: string | undefined): void => {
  if (value !== undefined) element.setAttribute(name, sanitizeLabel(value, OVERLAY_LABEL_MAX));
};

/** The `data-kind`, `data-severity`, `data-source` and `data-confidence` of a mark. */
const provenanceAttrs = (element: Element, mark: Badge | Pin): void => {
  dataAttr(element, 'data-kind', mark.kind);
  dataAttr(element, 'data-severity', mark.severity);
  dataAttr(element, 'data-source', mark.source);
  dataAttr(element, 'data-confidence', 'confidence' in mark ? mark.confidence : undefined);
};

/** Where a resource is drawn: one rectangle per drawing of that resource. */
export type RectsOf = (resourceId: string) => readonly Rect[];

/** Imperative handle over the overlay layer of one mounted document. */
export interface OverlayLayer {
  /** Replaces everything painted for `kind`. */
  set(kind: string, cells: Readonly<Record<string, OverlayCell>>): void;
  /** Removes everything painted for `kind`. */
  clear(kind: string): void;
  /** Removes every painted overlay. */
  clearAll(): void;
  /** The overlay kinds currently painted, sorted. */
  kinds(): readonly string[];
}

interface Painter {
  readonly doc: Document;
  readonly kind: string;
  readonly rectsOf: RectsOf;
}

const element = <K extends keyof SVGElementTagNameMap>(doc: Document, name: K): SVGElementTagNameMap[K] =>
  doc.createElementNS(SVG_NAMESPACE, name);

const textNode = (doc: Document, value: string, x: number, y: number, anchor: string, fill: string): SVGTextElement => {
  const text = element(doc, 'text');
  text.setAttribute('x', String(x));
  text.setAttribute('y', String(y));
  text.setAttribute('text-anchor', anchor);
  text.setAttribute('font-size', '9');
  text.setAttribute('fill', fill);
  text.textContent = sanitizeLabel(value, OVERLAY_LABEL_MAX);
  return text;
};

/** Wraps `child` in an `<a>` when the host href passes the allowlist. */
const linked = (doc: Document, child: SVGGElement, href: string | undefined): SVGElement => {
  const safe = href === undefined ? undefined : safeHref(href);
  if (safe === undefined) return child;
  const anchor = element(doc, 'a');
  anchor.setAttribute('href', safe);
  anchor.append(child);
  return anchor;
};

/**
 * Longest label that still fits `available` pixels of pill, ellipsised when it
 * does not. A badge annotates ONE resource, so it may never be wider than that
 * resource's own box: with the 64-character ceiling alone a pill reached 394 px
 * over a 120 px tile and covered its two neighbours, whose labels then printed
 * on top of each other. The untruncated text stays on the group's provenance
 * attributes, so the inspector still shows it in full.
 */
const fitLabel = (value: string, available: number): string => {
  const max = Math.max(Math.floor((available - 10) / BADGE_CHAR_WIDTH), 1);
  return value.length <= max ? value : `${value.slice(0, Math.max(max - 1, 1))}…`;
};

const paintBadge = (painter: Painter, badge: Badge, rect: Rect, right: number): { readonly node: SVGElement; readonly right: number } => {
  const full = sanitizeLabel(badgeText(badge), OVERLAY_LABEL_MAX);
  // Never past the tile's own left edge: `right` walks leftwards badge by badge,
  // so the room left is what separates it from the rectangle's origin.
  const room = Math.max(Math.min(right - rect.x, rect.w), BADGE_HEIGHT);
  const label = fitLabel(full, room);
  const width = Math.min(Math.max(label.length * BADGE_CHAR_WIDTH + 10, BADGE_HEIGHT), room);
  const x = right - width;
  const y = rect.y - BADGE_HEIGHT - BADGE_GAP;
  const group = element(painter.doc, 'g');
  group.setAttribute('class', OVERLAY_BADGE_CLASS);
  provenanceAttrs(group, badge);
  const pill = element(painter.doc, 'rect');
  pill.setAttribute('x', String(x));
  pill.setAttribute('y', String(y));
  pill.setAttribute('width', String(width));
  pill.setAttribute('height', String(BADGE_HEIGHT));
  pill.setAttribute('rx', '8');
  pill.setAttribute('fill', severityToken(badge.severity));
  const text = textNode(painter.doc, label, x + width / 2, y + 11, 'middle', severityTextToken(badge.severity));
  // The full label survives truncation as a native tooltip and for the inspector.
  if (label !== full) {
    const title = element(painter.doc, 'title');
    title.textContent = full;
    group.append(title);
  }
  group.append(pill, text);
  return { node: linked(painter.doc, group, badge.href), right: x - BADGE_GAP };
};

const paintPin = (painter: Painter, pin: Pin, rect: Rect, index: number, cellId: string, resourceId: string): SVGElement => {
  const cx = rect.x + PIN_RADIUS + index * PIN_GAP;
  const cy = rect.y - PIN_RADIUS - BADGE_GAP;
  const group = element(painter.doc, 'g');
  group.id = `${cellId}-pin-${String(index)}`;
  group.setAttribute('class', OVERLAY_PIN_CLASS);
  group.setAttribute('data-id', resourceId);
  provenanceAttrs(group, pin);
  const dot = element(painter.doc, 'circle');
  dot.setAttribute('cx', String(cx));
  dot.setAttribute('cy', String(cy));
  dot.setAttribute('r', String(PIN_RADIUS));
  dot.setAttribute('fill', severityToken(pin.severity));
  const label = textNode(painter.doc, pin.label, cx, cy + 3, 'middle', severityTextToken(pin.severity));
  label.setAttribute('aria-hidden', 'false');
  group.append(dot, label);
  return linked(painter.doc, group, pin.href);
};

const paintCell = (painter: Painter, resourceId: string, cell: OverlayCell, rect: Rect, index: number): SVGGElement => {
  const group = element(painter.doc, 'g');
  group.setAttribute('class', OVERLAY_CELL_CLASS);
  group.setAttribute(OVERLAY_KIND_ATTRIBUTE, painter.kind);
  group.setAttribute('data-id', resourceId);
  group.setAttribute('data-index', String(index));
  const cellId = `cm-ov-${slug(painter.kind)}-${slug(resourceId)}-${String(index)}`;
  group.id = cellId;
  if (cell.status !== undefined) group.setAttribute('data-status', cell.status);
  group.append(...paintArcs(painter.doc, cellId, resourceId, cell.arcs ?? [], rect, painter.rectsOf));
  let right = rect.x + rect.w;
  for (const badge of cell.badges) {
    const painted = paintBadge(painter, badge, rect, right);
    right = painted.right;
    group.append(painted.node);
  }
  (cell.pins ?? []).forEach((pin, pinIndex) => group.append(paintPin(painter, pin, rect, pinIndex, cellId, resourceId)));
  return group;
};

/**
 * Builds the overlay handle of one mounted document.
 *
 * @param layer - The `<g data-layer="overlay">` of the document.
 * @param rectsOf - Where a resource is drawn; an empty list hides the cell.
 */
export const createOverlayLayer = (layer: SVGGElement, rectsOf: RectsOf): OverlayLayer => {
  const doc = layer.ownerDocument;
  const painted = new Set<string>();

  const clear = (kind: string): void => {
    for (const child of [...layer.children]) {
      if (child.getAttribute(OVERLAY_KIND_ATTRIBUTE) === kind) child.remove();
    }
    painted.delete(kind);
  };

  return {
    set: (kind, cells) => {
      clear(kind);
      const painter: Painter = { doc, kind, rectsOf };
      let count = 0;
      for (const resourceId of Object.keys(cells).sort()) {
        const cell = cells[resourceId];
        if (cell === undefined) continue;
        for (const [index, rect] of rectsOf(resourceId).entries()) {
          layer.append(paintCell(painter, resourceId, cell, rect, index));
          count += 1;
        }
      }
      if (count > 0) painted.add(kind);
    },
    clear,
    clearAll: () => {
      layer.replaceChildren();
      painted.clear();
    },
    kinds: () => [...painted].sort(),
  };
};
