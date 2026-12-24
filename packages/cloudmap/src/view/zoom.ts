// SPDX-License-Identifier: MIT

/**
 * Pan, zoom and fit-to-view over a mounted document, on `d3-zoom` + `d3-selection`
 * (ISC). The behaviour writes one `transform` attribute on the scene layer — the
 * same string an exported document would carry — and never animates: `d3-transition`
 * is not used, so a reduced-motion host has nothing to opt out of here.
 */
import { select } from 'd3-selection';
import { type D3ZoomEvent, type ZoomTransform, zoom as d3Zoom, zoomIdentity, zoomTransform } from 'd3-zoom';

import type { Rect } from '../render/scene.js';

/** Smallest and largest scale a viewer allows by default. */
export const DEFAULT_SCALE_EXTENT: readonly [number, number] = Object.freeze([0.1, 8] as [number, number]);
/** Blank space kept around the fitted rectangle, in layout units. */
export const DEFAULT_FIT_PADDING = 24;

/** Size of the drawing surface in CSS pixels. */
export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/**
 * A measured surface: its size AND the origin of the coordinate system the
 * transform is written in. A host override and a pixel box both start at (0, 0);
 * a `viewBox` does not, and that is the whole reason this type exists.
 */
export interface Surface extends Viewport {
  readonly x: number;
  readonly y: number;
}

/** Options of {@link createZoomController}. */
export interface ZoomOptions {
  /** Scale bounds (default {@link DEFAULT_SCALE_EXTENT}). */
  readonly scaleExtent?: readonly [number, number] | undefined;
  /** Blank space around a fitted rectangle (default {@link DEFAULT_FIT_PADDING}). */
  readonly fitPadding?: number | undefined;
  /** Overrides the measured surface; required where layout boxes are always zero. */
  readonly viewport?: (() => Viewport) | undefined;
  /** Called on every transform change, including programmatic ones. */
  readonly onTransform?: ((transform: ZoomTransform) => void) | undefined;
  /**
   * Whether a gesture may START a pan. Returning `false` leaves the event to the
   * host — which is the only way a host can own a drag on a shape that sits
   * inside the very element this behaviour is bound to.
   *
   * It exists because without it there is no such way: d3's own filter accepts
   * every primary press anywhere on the `<svg>`, so an editor that moves a box
   * on pointerdown ends up running a drag and a pan on one pointer, and the
   * whole diagram travels while the box stays under the cursor.
   *
   * WHEEL IS NEVER ASKED. Zooming while the pointer rests on a node is ordinary,
   * and a host refusing a pan is not refusing a zoom.
   */
  readonly filter?: ((event: Event) => boolean) | undefined;
}

/** Imperative handle over the zoom behaviour of one mounted document. */
export interface ZoomController {
  /** The transform currently applied. */
  transform(): ZoomTransform;
  /** Applies a transform verbatim. */
  apply(transform: ZoomTransform): ZoomTransform;
  /** Scales and centres `rect` inside the viewport. */
  fitToView(rect: Rect): ZoomTransform;
  /** Multiplies the current scale, keeping the viewport centre fixed. */
  zoomBy(factor: number): ZoomTransform;
  /** Back to the identity transform. */
  reset(): ZoomTransform;
  /** Pans so the scene point (`x`, `y`) sits at the centre of the surface, keeping the scale. */
  centerOn(x: number, y: number): ZoomTransform;
  /** Removes every listener the behaviour installed; later calls are inert. */
  destroy(): void;
}

const parseViewBox = (svg: SVGSVGElement): Surface | undefined => {
  const parts = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const [x, y, width, height] = parts;
  return parts.length === 4 &&
    parts.every((value) => Number.isFinite(value)) &&
    (width ?? 0) > 0 &&
    (height ?? 0) > 0
    ? { x: x ?? 0, y: y ?? 0, width: width ?? 1, height: height ?? 1 }
    : undefined;
};

/**
 * Measured surface, in the coordinate system the transform is written in.
 *
 * The transform goes on a group INSIDE the SVG, so it lives in user space — and
 * when the document carries a `viewBox`, user space is already mapped onto the
 * pixel box by the browser. Measuring in CSS pixels there fits the scene a
 * SECOND time: a 2458 x 1472 scene in a 976 x 567 panel came out at
 * 0.385 x 0.385 = 0.148 and every tile arrived 18 px wide.
 *
 * So the viewBox wins whenever there is one. The host override stands in for the
 * pixel box where a layout box reads zero (jsdom), which can only matter when no
 * viewBox is set.
 */
export const measureSurface = (svg: SVGSVGElement, viewport: (() => Viewport) | undefined): Surface => {
  const box = parseViewBox(svg);
  if (box !== undefined) return box;
  const override = viewport?.();
  if (override !== undefined && override.width > 0 && override.height > 0) return { x: 0, y: 0, ...override };
  if (svg.clientWidth > 0 && svg.clientHeight > 0) return { x: 0, y: 0, width: svg.clientWidth, height: svg.clientHeight };
  return { x: 0, y: 0, width: 1, height: 1 };
};

const measure = measureSurface;

const clamp = (value: number, [min, max]: readonly [number, number]): number => Math.min(Math.max(value, min), max);

/**
 * Installs pan/zoom on `svg`, writing the transform onto `target`.
 *
 * @param svg - The mounted root; receives the wheel, drag and touch listeners.
 * @param target - The group the transform attribute is written to.
 * @param options - Scale bounds, padding, viewport override and change hook.
 */
export const createZoomController = (svg: SVGSVGElement, target: SVGGElement, options: ZoomOptions = {}): ZoomController => {
  const extent = options.scaleExtent ?? DEFAULT_SCALE_EXTENT;
  const padding = options.fitPadding ?? DEFAULT_FIT_PADDING;
  const selection = select(svg);
  let destroyed = false;

  const behavior = d3Zoom<SVGSVGElement, unknown>()
    .scaleExtent([extent[0], extent[1]])
    .extent((): [[number, number], [number, number]] => {
      const { width, height } = measure(svg, options.viewport);
      return [
        [0, 0],
        [width, height],
      ];
    })
    .filter((event: Event) => {
      // d3's own default, restated because supplying a filter REPLACES it:
      // ctrl+press is the context menu on macOS, and a secondary button is not a
      // pan. `wheel` is exempt from the ctrl rule because ctrl+wheel is a zoom.
      const gesture = event as Event & { readonly ctrlKey?: boolean; readonly button?: number };
      const dflt = (gesture.ctrlKey !== true || event.type === 'wheel') && !gesture.button;
      if (!dflt) return false;
      // A host only ever refuses a PAN; see `ZoomOptions.filter`.
      return event.type === 'wheel' || (options.filter?.(event) ?? true);
    })
    .on('zoom', (event: D3ZoomEvent<SVGSVGElement, unknown>) => {
      target.setAttribute('transform', event.transform.toString());
      options.onTransform?.(event.transform);
    });
  selection.call(behavior);

  const current = (): ZoomTransform => zoomTransform(svg);

  const apply = (transform: ZoomTransform): ZoomTransform => {
    if (destroyed) return current();
    behavior.transform(selection, transform);
    return current();
  };

  const fitToView = (rect: Rect): ZoomTransform => {
    if (destroyed) return current();
    const { x, y, width, height } = measure(svg, options.viewport);
    const w = Math.max(rect.w + padding * 2, 1);
    const h = Math.max(rect.h + padding * 2, 1);
    const k = clamp(Math.min(width / w, height / h), extent);
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    // The CENTRE of the visible surface, not half its size: a `viewBox` whose
    // origin is not (0, 0) shifts user space, and centring on `width / 2` would
    // cancel that offset a second time. At 2D's minX of -8 the error was
    // invisible; an isometric hull starting at -6472 put the whole map off the
    // canvas at every viewport width.
    return apply(zoomIdentity.translate(x + width / 2 - cx * k, y + height / 2 - cy * k).scale(k));
  };

  return {
    transform: current,
    apply,
    fitToView,
    zoomBy: (factor) => {
      if (destroyed) return current();
      behavior.scaleBy(selection, factor);
      return current();
    },
    reset: () => apply(zoomIdentity),
    centerOn: (x, y) => {
      if (destroyed) return current();
      behavior.translateTo(selection, x, y);
      return current();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      selection.on('.zoom', null);
    },
  };
};
