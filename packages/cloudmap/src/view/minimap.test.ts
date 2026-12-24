// SPDX-License-Identifier: MIT
/**
 * @vitest-environment jsdom
 */
import { zoomIdentity } from 'd3-zoom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SVG_NAMESPACE } from '../render/svg.js';
import { MINIMAP_CLASS, MINIMAP_SCENE_CLASS, MINIMAP_VIEWPORT_CLASS, createMinimap } from './minimap.js';
import { testViewport } from './testing.js';

const BOUNDS = { x: 0, y: 0, w: 1600, h: 1200 } as const;

describe('createMinimap', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    document.body.replaceChildren();
    const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
    const scene = document.createElementNS(SVG_NAMESPACE, 'g');
    scene.id = 'scene';
    svg.append(scene);
    host = document.createElement('div');
    document.body.append(svg, host);
  });

  it('draws the scene through <use href="#scene"> inside its own viewBox', () => {
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport });
    expect(host.contains(minimap.element)).toBe(true);
    expect(minimap.element.getAttribute('class')).toBe(MINIMAP_CLASS);
    expect(minimap.element.getAttribute('viewBox')).toBe('0 0 1600 1200');
    expect(minimap.element.getAttribute('aria-hidden')).toBe('true');
    const use = minimap.element.querySelector('use');
    expect(use?.getAttribute('href')).toBe('#scene');
    expect(minimap.element.querySelector(`.${MINIMAP_VIEWPORT_CLASS}`)).not.toBeNull();
    minimap.destroy();
  });

  it('starts at the identity transform: the viewport rectangle is the whole surface', () => {
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport });
    const rect = minimap.element.querySelector(`.${MINIMAP_VIEWPORT_CLASS}`);
    expect(rect?.getAttribute('x')).toBe('0');
    expect(rect?.getAttribute('y')).toBe('0');
    expect(rect?.getAttribute('width')).toBe('800');
    expect(rect?.getAttribute('height')).toBe('600');
    minimap.destroy();
  });

  it('tracks a zoom transform: the rectangle is the inverse image of the surface', () => {
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport });

    minimap.update(zoomIdentity.translate(10, 20).scale(2));

    const rect = minimap.element.querySelector(`.${MINIMAP_VIEWPORT_CLASS}`);
    expect(rect?.getAttribute('x')).toBe('-5');
    expect(rect?.getAttribute('y')).toBe('-10');
    expect(rect?.getAttribute('width')).toBe('400');
    expect(rect?.getAttribute('height')).toBe('300');
    // the <use> clones the transformed scene layer, so the clone is un-transformed here
    expect(minimap.element.querySelector(`.${MINIMAP_SCENE_CLASS}`)?.getAttribute('transform')).toBe('scale(0.5) translate(-10,-20)');
    minimap.destroy();
  });

  it('follows a bounds change and keeps its pixel size', () => {
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport, width: 240, height: 160 });
    expect(minimap.element.getAttribute('width')).toBe('240');
    expect(minimap.element.getAttribute('height')).toBe('160');
    minimap.setBounds({ x: -10, y: 5, w: 100, h: 50 });
    expect(minimap.element.getAttribute('viewBox')).toBe('-10 5 100 50');
    minimap.destroy();
  });

  it('paints with tokens only', () => {
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport });
    const markup = minimap.element.outerHTML;
    for (const literal of markup.match(/#[0-9a-f]{6}/gi) ?? []) expect(markup).toContain(`, ${literal})`);
    expect(markup).toMatch(/var\(--cm-/);
    minimap.destroy();
  });

  it('reports a click as a scene point', () => {
    const onNavigate = vi.fn();
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport, width: 160, height: 120, onNavigate });
    vi.spyOn(minimap.element, 'getBoundingClientRect').mockReturnValue({
      x: 100, y: 50, width: 160, height: 120, top: 50, left: 100, right: 260, bottom: 170, toJSON: () => ({}),
    });

    minimap.element.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 180, clientY: 110 }));

    expect(onNavigate).toHaveBeenCalledExactlyOnceWith({ x: 800, y: 600 });
    minimap.destroy();
  });

  it('destroy removes the element and later updates are inert', () => {
    const minimap = createMinimap(host, { bounds: BOUNDS, surface: testViewport });
    const element = minimap.element;
    minimap.destroy();
    expect(host.contains(element)).toBe(false);
    minimap.update(zoomIdentity.scale(4));
    expect(element.querySelector(`.${MINIMAP_VIEWPORT_CLASS}`)?.getAttribute('width')).toBe('800');
  });
});
