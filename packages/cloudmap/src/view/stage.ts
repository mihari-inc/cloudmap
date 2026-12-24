// SPDX-License-Identifier: MIT

/**
 * The mounted document: everything the viewer owns that lives in the DOM — the
 * `<svg>` inside the container, the node index, the zoom behaviour, the overlay
 * layer and the paint state (dimming, selection).
 *
 * The stage never listens to anything and never talks to the host: `viewer.ts`
 * wires events and the public API on top of it. Swapping a scene rebuilds the
 * document in place and replays the zoom transform, the dim and the overlays, so
 * a Group By never loses what the user was looking at.
 */
import type { OverlayCell } from '../model/view.js';
import type { Rect, SceneGraph } from '../render/scene.js';
import { sceneBounds } from '../render/scene.js';
import type { SvgOptions } from '../render/svg.js';
import { renderSvg } from '../render/svg.js';
import type { ViewNode } from './dom.js';
import { NODE_SELECTOR, indexViewNodes, overlayLayerOf, parseSvgMarkup, sceneLayerOf } from './dom.js';
import type { OverlayLayer } from './overlay-layer.js';
import { createOverlayLayer } from './overlay-layer.js';
import type { SearchPredicate } from './search-dim.js';
import { DIM_TRANSITION, dim, undim } from './search-dim.js';
import type { Viewport, ZoomController } from './zoom.js';
import { createZoomController, measureSurface } from './zoom.js';

/** A transform-change listener (the `d3-zoom` transform, or anything with `x`, `y`, `k`). */
export type TransformListener = (transform: { readonly x: number; readonly y: number; readonly k: number }) => void;

/** Attribute a host sets to force reduced motion, on the container or any ancestor. */
export const REDUCED_MOTION_ATTRIBUTE = 'data-reduced-motion';

/** What the stage needs to draw and to move. */
export interface StageOptions {
  readonly svg?: SvgOptions | undefined;
  readonly reducedMotion: boolean;
  readonly scaleExtent?: readonly [number, number] | undefined;
  readonly fitPadding?: number | undefined;
  readonly viewport?: (() => Viewport) | undefined;
}

/** The mounted document and every paint operation over it. */
export interface Stage {
  readonly element: SVGSVGElement;
  /** Drawn nodes, in document order. */
  nodes(): readonly ViewNode[];
  /** The drawn node an event happened in, if any. */
  nodeAt(target: EventTarget | null): ViewNode | undefined;
  /** The scene drawn, `undefined` when the stage was mounted from markup. */
  scene(): SceneGraph | undefined;
  /** Draws another scene, replaying zoom, dim, selection and overlays. */
  setScene(next: SceneGraph): void;
  /** Scales and centres the whole scene. */
  fit(): void;
  /** Multiplies the current scale. */
  zoomBy(factor: number): void;
  /** Back to the identity transform. */
  resetZoom(): void;
  /** Pans so a scene point sits at the centre of the surface. */
  centerOn(x: number, y: number): void;
  /** Rectangle a fit-to-view covers: the scene bounds, or the mounted viewBox. */
  bounds(): Rect;
  /** Size of the drawing surface, in the coordinate system the transform is written in. */
  surface(): Viewport;
  /** Subscribes to transform changes; the returned function unsubscribes. */
  onTransform(listener: TransformListener): () => void;
  /** Dims every node the predicate rejects (`undefined` undims everything); answers the matches. */
  paint(matches: SearchPredicate | undefined): readonly string[];
  /** Marks one resource as selected, or clears the mark. */
  select(resourceId: string | null): void;
  /** The selected resource id. */
  selected(): string | null;
  setOverlay(kind: string, cells: Readonly<Record<string, OverlayCell>>): void;
  clearOverlay(kind: string): void;
  overlayKinds(): readonly string[];
  /** Unmounts the document and restores the container; idempotent. */
  destroy(): void;
}

/** The mounted document's own frame, when it has a usable one. */
const viewBoxOf = (element: SVGSVGElement): Rect | undefined => {
  const parts = (element.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const [x, y, w, h] = parts;
  return parts.length === 4 && Number.isFinite(w) && Number.isFinite(h) && (w ?? 0) > 0 && (h ?? 0) > 0
    ? { x: x ?? 0, y: y ?? 0, w: w ?? 1, h: h ?? 1 }
    : undefined;
};

/**
 * Rectangle a fit-to-view covers, and the frame a minimap draws.
 *
 * A FLAT scene is drawn in the coordinates it was laid out in, so its own bounds are
 * the picture. An ISOMETRIC one is not: the writer projects every rectangle and sizes
 * the viewBox to the projected hull, labels included, and that hull is a different
 * shape and a different place from the layout rectangle - `0 0 300 240` against
 * `-193.7 -56.43 429.83 300.86` for the same six boxes. Fitting the layout rectangle
 * scales an isometric map to a picture that is not on screen, which is how one
 * arrived at a fifth of its panel's height with dead space all round it.
 */
const boundsOf = (scene: SceneGraph | undefined, element: SVGSVGElement): Rect => {
  const frame = viewBoxOf(element);
  if (scene === undefined) return frame ?? { x: 0, y: 0, w: 1, h: 1 };
  if (scene.projection === 'iso' && frame !== undefined) return frame;
  return scene.bounds.w > 0 || scene.bounds.h > 0 ? scene.bounds : sceneBounds(scene.nodes);
};

const applyMountAttributes = (element: SVGSVGElement, reducedMotion: boolean): void => {
  element.setAttribute('width', '100%');
  element.setAttribute('height', '100%');
  element.setAttribute(REDUCED_MOTION_ATTRIBUTE, String(reducedMotion));
  element.style.display = 'block';
};

/**
 * Mounts a scene (or ready-made markup) into `container` and returns the paint surface.
 *
 * @param container - The element the `<svg>` is appended to; it is clipped, never scrolled.
 * @param source - A `SceneGraph`, or SVG markup to mount verbatim.
 * @param options - Motion flag and zoom knobs.
 */
export const createStage = (container: HTMLElement, source: SceneGraph | string, options: StageOptions): Stage => {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const element = parseSvgMarkup(typeof source === 'string' ? source : renderSvg(source, options.svg), doc);
  const overlays = new Map<string, Readonly<Record<string, OverlayCell>>>();
  const previousOverflow = container.style.overflow;

  let scene: SceneGraph | undefined = typeof source === 'string' ? undefined : source;
  let nodes: readonly ViewNode[] = [];
  let byElement: ReadonlyMap<Element, ViewNode> = new Map();
  let overlayLayer: OverlayLayer | undefined;
  let zoom: ZoomController | undefined;
  let matcher: SearchPredicate | undefined;
  let selectedId: string | null = null;
  const transformListeners = new Set<TransformListener>();

  const rectsOf = (resourceId: string): readonly Rect[] =>
    nodes.flatMap((node) => (node.resourceId === resourceId && node.rect !== undefined ? [node.rect] : []));

  const markSelection = (): void => {
    for (const node of nodes) {
      if (selectedId !== null && node.resourceId === selectedId) node.element.setAttribute('data-selected', 'true');
      else node.element.removeAttribute('data-selected');
    }
  };

  const paint = (matches: SearchPredicate | undefined): readonly string[] => {
    matcher = matches;
    const matched: string[] = [];
    for (const node of nodes) {
      const hit = matches === undefined || matches({ resourceId: node.resourceId, text: node.text });
      if (hit) matched.push(node.resourceId);
      for (const target of node.dimTargets) {
        if (hit) undim(target);
        else dim(target, { transition: options.reducedMotion ? null : DIM_TRANSITION });
      }
    }
    return [...new Set(matched)];
  };

  const rebind = (): void => {
    nodes = indexViewNodes(element);
    byElement = new Map(nodes.map((node) => [node.element, node]));
    overlayLayer = createOverlayLayer(overlayLayerOf(element), rectsOf);
    const transform = zoom?.transform();
    zoom?.destroy();
    zoom = createZoomController(element, sceneLayerOf(element), {
      scaleExtent: options.scaleExtent,
      fitPadding: options.fitPadding,
      viewport: options.viewport,
      onTransform: (next) => {
        for (const listener of [...transformListeners]) listener(next);
      },
    });
    if (transform !== undefined) zoom.apply(transform);
    for (const [kind, cells] of overlays) overlayLayer.set(kind, cells);
    paint(matcher);
    markSelection();
  };

  applyMountAttributes(element, options.reducedMotion);
  container.style.overflow = 'hidden';
  container.append(element);
  rebind();

  return {
    element,
    nodes: () => nodes,
    nodeAt: (target) => {
      if (view === null || !(target instanceof view.Element)) return undefined;
      const group = target.closest(NODE_SELECTOR);
      return group === null ? undefined : byElement.get(group);
    },
    scene: () => scene,
    setScene: (next) => {
      const parsed = parseSvgMarkup(renderSvg(next, options.svg), doc);
      for (const attribute of [...parsed.attributes]) element.setAttribute(attribute.name, attribute.value);
      applyMountAttributes(element, options.reducedMotion);
      element.replaceChildren(...parsed.childNodes);
      scene = next;
      rebind();
    },
    fit: () => {
      zoom?.fitToView(boundsOf(scene, element));
    },
    zoomBy: (factor) => {
      zoom?.zoomBy(factor);
    },
    resetZoom: () => {
      zoom?.reset();
    },
    centerOn: (x, y) => {
      zoom?.centerOn(x, y);
    },
    bounds: () => boundsOf(scene, element),
    surface: () => measureSurface(element, options.viewport),
    onTransform: (listener) => {
      transformListeners.add(listener);
      return () => transformListeners.delete(listener);
    },
    paint,
    select: (resourceId) => {
      selectedId = resourceId;
      markSelection();
    },
    selected: () => selectedId,
    setOverlay: (kind, cells) => {
      overlays.set(kind, cells);
      overlayLayer?.set(kind, cells);
    },
    clearOverlay: (kind) => {
      overlays.delete(kind);
      overlayLayer?.clear(kind);
    },
    overlayKinds: () => overlayLayer?.kinds() ?? [],
    destroy: () => {
      transformListeners.clear();
      zoom?.destroy();
      overlayLayer?.clearAll();
      overlays.clear();
      element.remove();
      container.style.overflow = previousOverflow;
      if (container.style.length === 0) container.removeAttribute('style');
    },
  };
};
