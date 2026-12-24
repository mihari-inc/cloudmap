// SPDX-License-Identifier: MIT
/**
 * @vitest-environment jsdom
 */
import { select } from 'd3-selection';
import { zoomIdentity } from 'd3-zoom';
import { beforeEach, describe, expect, it } from 'vitest';

import { SVG_NAMESPACE } from '../render/svg.js';
import { DEFAULT_SCALE_EXTENT, createZoomController } from './zoom.js';
import { testViewport } from './testing.js';

const svgTree = (): { svg: SVGSVGElement; target: SVGGElement } => {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  const target = document.createElementNS(SVG_NAMESPACE, 'g');
  svg.append(target);
  document.body.append(svg);
  return { svg, target };
};

describe('createZoomController', () => {
  let svg: SVGSVGElement;
  let target: SVGGElement;

  beforeEach(() => {
    document.body.replaceChildren();
    ({ svg, target } = svgTree());
  });

  it('fits against the viewBox, not the pixel box, when the document carries one', () => {
    // The transform written on the target lives INSIDE the SVG's user space, and
    // a `viewBox` with `width=100%` already maps that space onto the pixel box.
    // Measuring the surface in CSS pixels there fits the scene a SECOND time: the
    // running map came out at 0.385 x 0.385 = 0.148 and every tile was 18 px wide.
    svg.setAttribute('viewBox', '0 0 1000 500');
    Object.defineProperty(svg, 'clientWidth', { value: 200, configurable: true });
    Object.defineProperty(svg, 'clientHeight', { value: 100, configurable: true });

    const zoom = createZoomController(svg, target);
    const transform = zoom.fitToView({ x: 0, y: 0, w: 1000, h: 500 });

    // The viewBox already shows exactly this rect: fitting it again is a no-op,
    // give or take the padding the controller keeps around the scene.
    expect(transform.k).toBeGreaterThan(0.8);
    expect(transform.k).toBeLessThanOrEqual(1);
    zoom.destroy();
  });

  // An isometric scene's hull starts far to the LEFT of the origin — the demo
  // estate's viewBox began at -6472 — and fitting it landed the whole map off
  // the right edge of the canvas at every viewport width. `parseViewBox` was
  // discarding minX/minY, so `fitToView` centred in a frame whose origin was 0
  // while the user space actually started at the viewBox origin, cancelling the
  // offset twice. At 2D's minX of -8 the error was invisible; at -6472 it was
  // the whole map.
  it('fits a scene whose viewBox origin is not zero', () => {
    svg.setAttribute('viewBox', '-6000 -400 1200 800');
    const zoom = createZoomController(svg, target);

    // A rect exactly filling the visible surface must come back centred in it.
    const rect = { x: -6000, y: -400, w: 1200, h: 800 };
    const { k, x, y } = zoom.fitToView(rect);

    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    // The scene centre must land on the centre of the VISIBLE surface, which is
    // the viewBox centre — not on (width / 2, height / 2).
    expect(x + cx * k).toBeCloseTo(-6000 + 1200 / 2, 6);
    expect(y + cy * k).toBeCloseTo(-400 + 800 / 2, 6);
    zoom.destroy();
  });

  it('fitToView sets a transform on the target', () => {
    const zoom = createZoomController(svg, target, { viewport: testViewport });
    expect(target.getAttribute('transform')).toBeNull();

    const transform = zoom.fitToView({ x: 0, y: 0, w: 400, h: 200 });

    expect(transform.k).toBeGreaterThan(1);
    expect(target.getAttribute('transform')).toMatch(/^translate\(.+\) scale\(/);
    zoom.destroy();
  });

  it('centres the fitted rectangle in the viewport', () => {
    const zoom = createZoomController(svg, target, { viewport: testViewport, fitPadding: 0 });
    const { k, x, y } = zoom.fitToView({ x: 0, y: 0, w: 400, h: 200 });
    expect(k).toBeCloseTo(2, 5);
    expect(x).toBeCloseTo(0, 5);
    expect(y).toBeCloseTo(100, 5);
    zoom.destroy();
  });

  it('clamps the fitted scale to the extent', () => {
    const zoom = createZoomController(svg, target, { viewport: testViewport, scaleExtent: [0.5, 1] });
    expect(zoom.fitToView({ x: 0, y: 0, w: 10, h: 10 }).k).toBe(1);
    zoom.destroy();
  });

  it('zoomBy multiplies the current scale and reset returns to identity', () => {
    const zoom = createZoomController(svg, target, { viewport: testViewport });
    zoom.fitToView({ x: 0, y: 0, w: 800, h: 600 });
    const before = zoom.transform().k;
    expect(zoom.zoomBy(2).k).toBeCloseTo(before * 2, 5);
    expect(zoom.reset().k).toBe(1);
    expect(target.getAttribute('transform')).toBe('translate(0,0) scale(1)');
    zoom.destroy();
  });

  it('exposes the default scale extent', () => {
    expect(DEFAULT_SCALE_EXTENT[0]).toBeGreaterThan(0);
    expect(DEFAULT_SCALE_EXTENT[1]).toBeGreaterThan(DEFAULT_SCALE_EXTENT[0]);
  });

  it('measures the surface from the viewBox when no viewport is given', () => {
    svg.setAttribute('viewBox', '0 0 400 200');
    const zoom = createZoomController(svg, target, { fitPadding: 0 });
    expect(zoom.fitToView({ x: 0, y: 0, w: 400, h: 200 }).k).toBeCloseTo(1, 5);
    zoom.destroy();
  });

  it('falls back to a unit surface and still respects the extent', () => {
    const zoom = createZoomController(svg, target, { fitPadding: 0, scaleExtent: [0.25, 4] });
    expect(zoom.fitToView({ x: 0, y: 0, w: 400, h: 200 }).k).toBe(0.25);
    zoom.destroy();
  });

  it('reports every transform change and applies one verbatim', () => {
    const seen: number[] = [];
    const zoom = createZoomController(svg, target, { viewport: testViewport, onTransform: (t) => seen.push(t.k) });
    const applied = zoom.apply(zoomIdentity.translate(5, 6).scale(3));
    expect(applied.k).toBe(3);
    expect(zoom.transform().x).toBe(5);
    expect(seen).toEqual([3]);
    zoom.destroy();
  });

  it('destroy removes the d3 listeners and later calls are inert', () => {
    const zoom = createZoomController(svg, target, { viewport: testViewport });
    expect(select(svg).on('wheel.zoom')).toBeTypeOf('function');

    zoom.destroy();

    expect(select(svg).on('wheel.zoom')).toBeUndefined();
    const after = target.getAttribute('transform');
    zoom.fitToView({ x: 0, y: 0, w: 400, h: 200 });
    expect(target.getAttribute('transform')).toBe(after);
  });
});

describe('createZoomController — the host may refuse a pan', () => {
  let svg: SVGSVGElement;
  let target: SVGGElement;

  beforeEach(() => {
    document.body.replaceChildren();
    ({ svg, target } = svgTree());
  });

  /**
   * A press on the surface, as d3 sees one. `pointerdown` is not enough: d3-zoom
   * listens for `mousedown`, which is why a host that only stopped the pointer
   * event still got panned.
   */
  const press = (node: Element): void =>
    void node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));

  it('IS CONSULTED on a press — without this the refusal below would assert nothing', () => {
    // The control. jsdom cannot carry a gesture through d3 (a MouseEvent there
    // refuses a `view` — the constructor throws on one — and d3 binds move/up on
    // `event.view`), so "no transform happened" is true of every press in this
    // environment and proves nothing on its own. What IS observable, and is the
    // whole mechanism, is that d3 puts the press to the host's filter at all: if it
    // did not, a host could refuse all day and still be panned — which is exactly
    // the bug.
    //
    // The filter answers `false` here for the same reason: on `true` d3 walks
    // straight into `nodrag(event.view)` and dies on the null, and jsdom reports
    // that from inside its own listener dispatch as an unhandled error — one the
    // runner then carries across the whole suite. The claim under test is that the
    // filter was REACHED, and the answer it gives does not bear on it.
    const asked: string[] = [];
    createZoomController(svg, target, { ...testViewport, filter: (event) => (asked.push(event.type), false) });
    press(svg);
    expect(asked).toEqual(['mousedown']);
  });

  it('LEAVES THE GESTURE ALONE when the host refuses it — the drag-versus-pan bug', () => {
    // THE DEFECT THIS PINS. The editor moves a box on pointerdown. d3's own filter
    // accepts every primary press anywhere on the <svg>, so the drag and a pan ran
    // on one pointer: measured on the running app, the scene layer travelled the
    // full 120x90 of the gesture while the box it was meant to move moved 7x4, and
    // every OTHER box on the diagram travelled with it.
    //
    // It survived because the host's guard lived only in its own fallback
    // recogniser, and every spec pins that fallback (`zoom: null`) — so the guard
    // was green in the suite and absent from the product. This asserts it where
    // production actually runs.
    const seen: string[] = [];
    createZoomController(svg, target, {
      ...testViewport,
      onTransform: () => seen.push('transform'),
      filter: () => false,
    });
    press(svg);
    expect(seen).toEqual([]);
    expect(target.getAttribute('transform')).toBeNull();
  });

  it('never asks the host about a wheel: refusing a pan is not refusing a zoom', () => {
    const asked: string[] = [];
    createZoomController(svg, target, {
      ...testViewport,
      filter: (event) => {
        asked.push(event.type);
        return false;
      },
    });
    svg.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 }));
    expect(asked).not.toContain('wheel');
  });

  it('still refuses a secondary button and a ctrl-press, filter or none', () => {
    const asked: string[] = [];
    createZoomController(svg, target, { ...testViewport, filter: (event) => (asked.push(event.type), true) });
    svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 }));
    svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
    // d3's own defaults are restated by the filter wrapper, so neither press is
    // ever put to the host — it would be asked about gestures it cannot refuse.
    expect(asked).toEqual([]);
  });
});
