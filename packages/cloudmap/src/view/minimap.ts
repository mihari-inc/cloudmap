// SPDX-License-Identifier: MIT

/**
 * The minimap: a second, small `<svg>` in the same document that draws the scene
 * layer through `<use href="#scene">` — no second render, no copy of the DOM — and
 * a viewport rectangle that follows the zoom transform. The `<use>` clones the
 * scene layer *with* the transform the zoom writes on it, so the clone is wrapped
 * in the inverse transform and the minimap always shows the whole, unmoved scene.
 *
 * Colours are `var(--cm-*)` tokens with literal fallbacks, like every other
 * drawing. Nothing here listens to the main document: the owner calls `update()`
 * on every transform change and `setBounds()` when the scene changes.
 */
import type { Rect } from '../render/scene.js';
import { token } from '../render/tokens.js';
import { SCENE_LAYER_ID } from './dom.js';
import { SVG_NAMESPACE } from '../render/svg.js';
import type { Viewport } from './zoom.js';

/** Class of the minimap `<svg>`. */
export const MINIMAP_CLASS = 'cm-minimap';
/** Class of the group wrapping the `<use>` of the scene layer. */
export const MINIMAP_SCENE_CLASS = 'cm-minimap-scene';
/** Class of the viewport rectangle. */
export const MINIMAP_VIEWPORT_CLASS = 'cm-minimap-viewport';
/** Pixel size of a minimap when the options give none. */
export const DEFAULT_MINIMAP_SIZE: Viewport = Object.freeze({ width: 200, height: 140 });

/** The part of a zoom transform the minimap reads. */
export interface TransformLike {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

/** A point in scene coordinates. */
export interface ScenePoint {
  readonly x: number;
  readonly y: number;
}

/** Options of {@link createMinimap}. */
export interface MinimapOptions {
  /** Scene rectangle the minimap shows (its viewBox). */
  readonly bounds: Rect;
  /** Size of the main drawing surface, in the coordinate system the transform is written in. */
  readonly surface: () => Viewport;
  /** Pixel width (default {@link DEFAULT_MINIMAP_SIZE}). */
  readonly width?: number | undefined;
  /** Pixel height (default {@link DEFAULT_MINIMAP_SIZE}). */
  readonly height?: number | undefined;
  /** Id of the scene layer to clone (default `scene`). */
  readonly sceneId?: string | undefined;
  /** Called with the scene point under a click, so the owner can centre the view there. */
  readonly onNavigate?: ((point: ScenePoint) => void) | undefined;
}

/** Imperative handle over one minimap. */
export interface Minimap {
  /** The minimap `<svg>`, appended to the container. */
  readonly element: SVGSVGElement;
  /** Moves the viewport rectangle and the counter-transform to follow `transform`. */
  update(transform: TransformLike): void;
  /** Changes the scene rectangle shown. */
  setBounds(bounds: Rect): void;
  /** Removes the element; later calls are inert. */
  destroy(): void;
}

/** Four decimals at most, no `-0`. */
const num = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const viewBoxOf = (bounds: Rect): string => `${num(bounds.x)} ${num(bounds.y)} ${num(Math.max(bounds.w, 1))} ${num(Math.max(bounds.h, 1))}`;

const setRect = (rect: SVGRectElement, box: Rect): void => {
  rect.setAttribute('x', num(box.x));
  rect.setAttribute('y', num(box.y));
  rect.setAttribute('width', num(Math.max(box.w, 0)));
  rect.setAttribute('height', num(Math.max(box.h, 0)));
};

/** The scene point under a client position, honouring `preserveAspectRatio="xMidYMid meet"`. */
const scenePointAt = (element: SVGSVGElement, bounds: Rect, clientX: number, clientY: number): ScenePoint => {
  const box = element.getBoundingClientRect();
  const scale = Math.min(box.width / Math.max(bounds.w, 1), box.height / Math.max(bounds.h, 1)) || 1;
  const offsetX = (box.width - bounds.w * scale) / 2;
  const offsetY = (box.height - bounds.h * scale) / 2;
  return { x: bounds.x + (clientX - box.left - offsetX) / scale, y: bounds.y + (clientY - box.top - offsetY) / scale };
};

const build = (doc: Document, options: MinimapOptions): { readonly svg: SVGSVGElement; readonly scene: SVGGElement; readonly ground: SVGRectElement; readonly viewport: SVGRectElement } => {
  const svg = doc.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('class', MINIMAP_CLASS);
  svg.setAttribute('width', String(options.width ?? DEFAULT_MINIMAP_SIZE.width));
  svg.setAttribute('height', String(options.height ?? DEFAULT_MINIMAP_SIZE.height));
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', viewBoxOf(options.bounds));
  const ground = doc.createElementNS(SVG_NAMESPACE, 'rect');
  ground.setAttribute('class', 'cm-minimap-ground');
  ground.setAttribute('fill', token('surface-0'));
  const scene = doc.createElementNS(SVG_NAMESPACE, 'g');
  scene.setAttribute('class', MINIMAP_SCENE_CLASS);
  scene.setAttribute('pointer-events', 'none');
  const use = doc.createElementNS(SVG_NAMESPACE, 'use');
  use.setAttribute('href', `#${options.sceneId ?? SCENE_LAYER_ID}`);
  scene.append(use);
  const viewport = doc.createElementNS(SVG_NAMESPACE, 'rect');
  viewport.setAttribute('class', MINIMAP_VIEWPORT_CLASS);
  viewport.setAttribute('fill', 'none');
  viewport.setAttribute('stroke', token('border'));
  viewport.setAttribute('stroke-width', '1.5');
  viewport.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(ground, scene, viewport);
  return { svg, scene, ground, viewport };
};

/**
 * Mounts a minimap of the document whose scene layer lives in `container`'s document.
 *
 * @param container - Element the minimap `<svg>` is appended to (same document as the scene).
 * @param options - Bounds, surface, size and navigation hook.
 */
export const createMinimap = (container: Element, options: MinimapOptions): Minimap => {
  const doc = container.ownerDocument;
  const parts = build(doc, options);
  let bounds = options.bounds;
  let destroyed = false;

  const update = (transform: TransformLike): void => {
    if (destroyed) return;
    const k = transform.k > 0 && Number.isFinite(transform.k) ? transform.k : 1;
    const { width, height } = options.surface();
    setRect(parts.viewport, { x: -transform.x / k, y: -transform.y / k, w: width / k, h: height / k });
    parts.scene.setAttribute('transform', `scale(${num(1 / k)}) translate(${num(-transform.x)},${num(-transform.y)})`);
  };

  const onClick = (event: MouseEvent): void => {
    if (destroyed) return;
    options.onNavigate?.(scenePointAt(parts.svg, bounds, event.clientX, event.clientY));
  };
  parts.svg.addEventListener('click', onClick);

  setRect(parts.ground, bounds);
  update({ x: 0, y: 0, k: 1 });
  container.append(parts.svg);

  return {
    element: parts.svg,
    update,
    setBounds: (next) => {
      if (destroyed) return;
      bounds = next;
      parts.svg.setAttribute('viewBox', viewBoxOf(next));
      setRect(parts.ground, next);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      parts.svg.removeEventListener('click', onClick);
      parts.svg.remove();
    },
  };
};
