// SPDX-License-Identifier: MIT
/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isCloudmapError } from '../errors.js';
import type { SceneGraph } from '../render/scene.js';
import { sceneBounds } from '../render/scene.js';
import { E_VIEW_RELAYOUT_UNAVAILABLE } from './groupby.js';
import { renderSvg } from '../render/svg.js';
import { DIM_OPACITY, DIM_TRANSITION } from './search-dim.js';
import { MINIMAP_VIEWPORT_CLASS } from './minimap.js';
import { OVERLAY_CELL_CLASS } from './overlay-layer.js';
import { demoResources, demoScene, makeHost, testViewport } from './testing.js';
import type { Viewer, ViewerOptions } from './viewer.js';
import { createViewer } from './viewer.js';

const RESOURCES = demoResources();
const BASE: ViewerOptions = { viewport: testViewport, resolveResource: (id) => RESOURCES.get(id) };

let host: HTMLDivElement;
let viewers: Viewer[] = [];

const mount = (source: SceneGraph | string = demoScene(), options: ViewerOptions = {}): Viewer => {
  const viewer = createViewer(host, source, { ...BASE, ...options });
  viewers = [...viewers, viewer];
  return viewer;
};

const group = (viewer: Viewer, id: string): SVGGElement => {
  const node = viewer.element.querySelector<SVGGElement>(`[data-id="${id}"]`);
  if (node === null) throw new Error(`no node ${id}`);
  return node;
};

const click = (target: Element): void => {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

beforeEach(() => {
  document.body.replaceChildren();
  host = makeHost(document);
  viewers = [];
});

afterEach(() => {
  for (const viewer of viewers) viewer.destroy();
});

describe('createViewer', () => {
  it('mounts the rendered svg inside the container', () => {
    const viewer = mount();
    expect(viewer.element.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(host.contains(viewer.element)).toBe(true);
    expect(viewer.element.querySelectorAll('.cm-node')).toHaveLength(3);
    expect(viewer.scene()?.nodes).toHaveLength(4);
  });

  it('mounts pre-rendered markup and strips scripts and event handlers', () => {
    const hostile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="scene"><script>alert(1)</script>` +
      `<g class="cm-node" data-id="a" onclick="alert(1)"><rect class="cm-tile" x="0" y="0" width="10" height="10"/>` +
      `<a href="javascript:alert(1)"><text>x</text></a></g></g></svg>`;
    const viewer = mount(hostile);
    expect(viewer.element.querySelector('script')).toBeNull();
    expect(group(viewer, 'a').hasAttribute('onclick')).toBe(false);
    expect(viewer.element.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(viewer.scene()).toBeUndefined();
  });

  it('fitToView sets a transform on the scene layer', () => {
    const viewer = mount();
    const scene = viewer.element.querySelector('#scene');
    expect(scene?.getAttribute('transform')).toBeNull();
    viewer.fitToView();
    expect(scene?.getAttribute('transform')).toMatch(/^translate\(.+\) scale\(/);
  });

  it('searchAndDim dims non-matches to 0.32 and clearSearch restores them', () => {
    const viewer = mount();

    const result = viewer.searchAndDim('kind=instance');

    expect(result.matched).toEqual(['web-1']);
    expect(result.total).toBe(4);
    expect(group(viewer, 'db-1').style.opacity).toBe(String(DIM_OPACITY));
    expect(group(viewer, 'cache-1').style.opacity).toBe('0.32');
    expect(group(viewer, 'web-1').style.opacity).toBe('');

    viewer.clearSearch();
    expect(group(viewer, 'db-1').getAttribute('style')).toBeNull();
    expect(viewer.query()).toBe('');
  });

  it('dims a container through its own chrome so a matching child stays lit', () => {
    const viewer = mount();
    viewer.searchAndDim('kind=instance');
    const container = group(viewer, 'vpc-1');
    expect(container.style.opacity).toBe('');
    expect(container.querySelector<SVGRectElement>('rect.cm-plane')?.style.opacity).toBe('0.32');
  });

  it('never re-lays out on search', () => {
    const viewer = mount();
    const before = group(viewer, 'db-1').querySelector('rect')?.getAttribute('x');
    viewer.searchAndDim('kind=instance');
    expect(group(viewer, 'db-1').querySelector('rect')?.getAttribute('x')).toBe(before);
  });

  it('animates the dim unless motion is reduced', () => {
    const animated = mount();
    animated.searchAndDim('kind=instance');
    expect(animated.reducedMotion).toBe(false);
    expect(group(animated, 'db-1').style.transition).toBe(DIM_TRANSITION);

    const still = mount(demoScene(), { reducedMotion: true });
    still.searchAndDim('kind=instance');
    expect(still.reducedMotion).toBe(true);
    expect(still.element.dataset['reducedMotion']).toBe('true');
    expect(group(still, 'db-1').style.transition).toBe('');
  });

  it('honours a data-reduced-motion attribute on an ancestor', () => {
    host.dataset['reducedMotion'] = 'true';
    const viewer = mount();
    expect(viewer.reducedMotion).toBe(true);
    viewer.searchAndDim('kind=instance');
    expect(group(viewer, 'db-1').style.transition).toBe('');
  });

  it('paints overlay badges on the right ids and clears them again', () => {
    const viewer = mount();

    viewer.setOverlay('security', {
      'db-1': { badges: [{ kind: 'finding', label: '2 high', severity: 'down' }], facts: [] },
    });

    const cells = [...viewer.element.querySelectorAll(`.${OVERLAY_CELL_CLASS}`)];
    expect(cells.map((cell) => cell.getAttribute('data-id'))).toEqual(['db-1']);
    expect(viewer.overlayKinds()).toEqual(['security']);

    viewer.clearOverlay('security');
    expect(viewer.element.querySelectorAll(`.${OVERLAY_CELL_CLASS}`)).toHaveLength(0);
    expect(viewer.overlayKinds()).toEqual([]);
  });

  it('emits hover and select events carrying resource ids', () => {
    const onHover = vi.fn();
    const onSelect = vi.fn();
    const viewer = mount(demoScene(), { onHover, onSelect });

    group(viewer, 'db-1').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(onHover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'hover', resourceId: 'db-1', nodeId: 'db-1' }));

    click(group(viewer, 'web-1').querySelector('rect') as Element);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'select', resourceId: 'web-1' }));
    expect(viewer.selected()).toBe('web-1');
    expect(group(viewer, 'web-1').getAttribute('data-selected')).toBe('true');

    click(viewer.element);
    expect(viewer.selected()).toBeNull();
    expect(group(viewer, 'web-1').hasAttribute('data-selected')).toBe(false);
  });

  it('on() subscribes and unsubscribes without touching the option callbacks', () => {
    const viewer = mount();
    const listener = vi.fn();
    const off = viewer.on('select', listener);
    click(group(viewer, 'db-1'));
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    click(group(viewer, 'web-1'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('groupBy delegates the re-layout, swaps the scene and keeps the overlay', async () => {
    const regrouped: SceneGraph = { ...demoScene(), nodes: demoScene().nodes.filter((n) => n.id !== 'cache-1') };
    const relayout = vi.fn(async () => regrouped);
    const viewer = mount(demoScene(), { relayout });
    viewer.setOverlay('security', { 'db-1': { badges: [{ kind: 'finding', count: 1 }], facts: [] } });

    const result = await viewer.groupBy('region');

    expect(result.applied).toBe(true);
    expect(relayout).toHaveBeenCalledTimes(1);
    expect(viewer.element.querySelectorAll('.cm-node')).toHaveLength(2);
    expect(viewer.element.querySelector(`.${OVERLAY_CELL_CLASS}`)?.getAttribute('data-id')).toBe('db-1');
    expect(viewer.groupKey()).toBe('region');
  });

  it('zooms and resets through the api', () => {
    const viewer = mount();
    viewer.fitToView();
    const fitted = viewer.element.querySelector('#scene')?.getAttribute('transform');
    viewer.zoomBy(2);
    expect(viewer.element.querySelector('#scene')?.getAttribute('transform')).not.toBe(fitted);
    viewer.resetZoom();
    expect(viewer.element.querySelector('#scene')?.getAttribute('transform')).toBe('translate(0,0) scale(1)');
  });

  it('fits a document mounted from markup to its viewBox', () => {
    const viewer = mount(renderSvg(demoScene()));
    expect(viewer.scene()).toBeUndefined();
    viewer.fitToView();
    expect(viewer.element.querySelector('#scene')?.getAttribute('transform')).toMatch(/^translate\(.+\) scale\(/);
  });

  it('selects and clears through the api', () => {
    const onSelect = vi.fn();
    const viewer = mount(demoScene(), { onSelect });

    viewer.select('db-1');
    expect(viewer.selected()).toBe('db-1');
    expect(group(viewer, 'db-1').getAttribute('data-selected')).toBe('true');

    viewer.select(null);
    expect(viewer.selected()).toBeNull();
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('reports the pointer leaving the scene', () => {
    const onHover = vi.fn();
    const viewer = mount(demoScene(), { onHover });
    group(viewer, 'db-1').dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    expect(onHover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resourceId: null, nodeId: null, element: null }));
  });

  it('an empty query undims everything and matches every node', () => {
    const viewer = mount();
    viewer.searchAndDim('kind=instance');
    const result = viewer.searchAndDim('  ');
    expect(result.matched).toEqual(['vpc-1', 'cache-1', 'db-1', 'web-1']);
    expect(group(viewer, 'db-1').getAttribute('style')).toBeNull();
  });

  it('setScene keeps the zoom transform, the search and the selection', () => {
    const viewer = mount();
    viewer.fitToView();
    const transform = viewer.element.querySelector('#scene')?.getAttribute('transform');
    viewer.select('db-1');
    viewer.searchAndDim('kind=instance');

    viewer.setScene({ ...demoScene(), nodes: demoScene().nodes.filter((node) => node.id !== 'cache-1') });

    expect(viewer.element.querySelector('#scene')?.getAttribute('transform')).toBe(transform);
    expect(group(viewer, 'db-1').style.opacity).toBe('0.32');
    expect(group(viewer, 'db-1').getAttribute('data-selected')).toBe('true');
    expect(viewer.element.querySelector('[data-id="cache-1"]')).toBeNull();
  });

  it('groupBy without a relayout function rejects with a typed error', async () => {
    const viewer = mount();
    const error: unknown = await viewer.groupBy('region').catch((e: unknown) => e);
    expect(isCloudmapError(error) && error.code).toBe(E_VIEW_RELAYOUT_UNAVAILABLE);
  });

  it('is inert once destroyed', () => {
    const viewer = mount();
    viewer.destroy();
    viewer.setOverlay('security', { 'web-1': { badges: [{ kind: 'finding' }], facts: [] } });
    viewer.setScene(demoScene());
    viewer.fitToView();
    expect(viewer.overlayKinds()).toEqual([]);
    expect(viewer.element.querySelectorAll('.cm-node')).toHaveLength(3);
  });

  it('destroy removes every listener and unmounts the svg', () => {
    const onSelect = vi.fn();
    const onHover = vi.fn();
    const viewer = mount(demoScene(), { onHover, onSelect });
    const node = group(viewer, 'web-1');
    const element = viewer.element;
    click(node);
    expect(onSelect).toHaveBeenCalledTimes(1);
    const removeListener = vi.spyOn(element, 'removeEventListener');

    viewer.destroy();

    const removed = [...new Set(removeListener.mock.calls.map(([type]) => type))];
    expect(removed).toEqual(expect.arrayContaining(['click', 'keydown', 'mouseout', 'mouseover', 'wheel']));
    click(node);
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onHover).not.toHaveBeenCalled();
    expect(host.contains(element)).toBe(false);
    expect(viewer.searchAndDim('kind=instance').matched).toEqual([]);
  });

  it('selects with the keyboard', () => {
    const onSelect = vi.fn();
    const viewer = mount(demoScene(), { onSelect });
    group(viewer, 'cache-1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resourceId: 'cache-1' }));
  });

  it('attaches a minimap that follows the zoom and the scene, and dies with the viewer', () => {
    const viewer = mount();
    const panel = document.createElement('div');
    document.body.append(panel);

    const minimap = viewer.attachMinimap(panel, { width: 200, height: 150 });

    expect(panel.contains(minimap.element)).toBe(true);
    expect(minimap.element.querySelector('use')?.getAttribute('href')).toBe('#scene');
    expect(minimap.element.getAttribute('viewBox')).toBe('0 0 300 240');
    const rect = minimap.element.querySelector(`.${MINIMAP_VIEWPORT_CLASS}`);
    const before = rect?.getAttribute('width');
    viewer.zoomBy(2);
    expect(rect?.getAttribute('width')).not.toBe(before);
    expect(Number(rect?.getAttribute('width'))).toBeCloseTo(Number(before) / 2, 5);

    const wider = demoScene().nodes.map((node) => (node.id === 'vpc-1' ? { ...node, rect: { ...node.rect, w: 600 } } : node));
    viewer.setScene({ ...demoScene(), nodes: wider, bounds: sceneBounds(wider) });
    expect(minimap.element.getAttribute('viewBox')).toBe('0 0 600 240');

    viewer.destroy();
    expect(panel.contains(minimap.element)).toBe(false);
  });

  it('fits an isometric scene to the PROJECTED picture, not to the flat hull it was laid out in', () => {
    // The rectangle a fit covers is observable through a minimap: it frames exactly
    // what `fitToView` scales to. An isometric document is drawn in screen space and
    // its viewBox is the projected hull, labels included; the scene's own `bounds`
    // are the layout rectangle, which is a different shape entirely. Fitting the
    // layout rectangle is why an isometric map arrived a fifth the height of its
    // panel with dead space all round it.
    const flat = demoScene();
    const viewer = mount({ ...flat, projection: 'iso' });
    const panel = document.createElement('div');
    document.body.append(panel);
    const minimap = viewer.attachMinimap(panel, { width: 200, height: 150 });

    const documentBox = viewer.element.getAttribute('viewBox');
    expect(documentBox).not.toBe(`${String(flat.bounds.x)} ${String(flat.bounds.y)} ${String(flat.bounds.w)} ${String(flat.bounds.h)}`);
    expect(minimap.element.getAttribute('viewBox')).toBe(documentBox);
  });

  it('still fits a flat scene to its own bounds', () => {
    const viewer = mount();
    const panel = document.createElement('div');
    document.body.append(panel);
    const minimap = viewer.attachMinimap(panel, { width: 200, height: 150 });
    expect(minimap.element.getAttribute('viewBox')).toBe('0 0 300 240');
  });

  it('centres the view on a scene point when the minimap is clicked', () => {
    const viewer = mount();
    const panel = document.createElement('div');
    document.body.append(panel);
    const minimap = viewer.attachMinimap(panel, { width: 300, height: 240 });
    vi.spyOn(minimap.element, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 300, height: 240, top: 0, left: 0, right: 300, bottom: 240, toJSON: () => ({}),
    });

    minimap.element.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 150, clientY: 120 }));

    // identity scale; the surface is the rendered viewBox (348 x 288, the scene plus 24 of
    // padding), so its centre (174, 144) now sits on the scene point (150, 120)
    expect(viewer.element.querySelector('#scene')?.getAttribute('transform')).toBe('translate(24,24) scale(1)');
    viewer.destroy();
  });

  it('accepts a scene rendered by the render module verbatim', () => {
    const viewer = mount(renderSvg(demoScene(), { snapshotId: 'snap-1' }));
    expect(viewer.element.getAttribute('data-snapshot')).toBe('snap-1');
    expect(viewer.element.querySelectorAll('.cm-node')).toHaveLength(3);
  });
});
