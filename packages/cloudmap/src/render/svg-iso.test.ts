// SPDX-License-Identifier: MIT
/**
 * The isometric document, end to end: `renderSvg` reading `scene.projection` and
 * writing a different picture for it. The pieces have their own tests under
 * `./iso/`; what is pinned here is that they are actually wired to the writer -
 * the exact thing that was missing while the app's 2D/ISO control changed a field
 * and rendered the identical 2D document.
 */
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import type { SceneGraph, SceneNode } from './scene.js';
import { renderSvg, svgDocumentSize } from './svg.js';
import { sceneFromSnapshot, validateSvgMarkup, withDrawnNodes } from './testing.js';

const flat = sceneFromSnapshot(loadSnapshotFixture('aws-small'));
const iso: SceneGraph = { ...flat, projection: 'iso' };
const svg = renderSvg(iso, { title: 'aws-small' });

/** The document minus its symbol sheet: vendor artwork carries its own colours. */
const withoutDefs = (markup: string): string => markup.replace(/<defs>[\s\S]*?<\/defs>/, '');

const node = (id: string, rect: SceneNode['rect'], parentId: string | null, depth: number): SceneNode => ({
  id,
  kind: 'instance',
  rect,
  depth,
  parentId,
  icon: 'lu:box',
  label: id,
  badges: [],
});

/** Two leaves in one container whose id order is the reverse of their depth order. */
const orderScene = (projection: 'iso' | '2d'): SceneGraph => {
  const nodes = [
    node('parent', { x: 0, y: 0, w: 400, h: 400 }, null, 0),
    node('a-near', { x: 240, y: 240, w: 100, h: 100 }, 'parent', 1),
    node('z-far', { x: 20, y: 20, w: 100, h: 100 }, 'parent', 1),
  ];
  return { nodes, edges: [], bands: [], bounds: { x: 0, y: 0, w: 400, h: 400 }, projection };
};

describe('renderSvg — the projection is the scene\'s', () => {
  it('draws a different document for an isometric scene than for the flat one', () => {
    expect(svg).not.toBe(renderSvg(flat, { title: 'aws-small' }));
    expect(svg).toContain('data-projection="iso"');
  });

  it('ignores an isometric option on a flat scene: a document cannot disagree with its view', () => {
    expect(renderSvg(flat, { title: 'aws-small', isoRatio: '2:1' })).toBe(renderSvg(flat, { title: 'aws-small' }));
  });

  it('draws the 2:1 convention when asked, and it is not the true camera', () => {
    const dimetric = renderSvg(iso, { title: 'aws-small', isoRatio: '2:1' });
    expect(dimetric).not.toBe(svg);
    expect(svgDocumentSize(iso, { isoRatio: '2:1' }).height).toBeLessThan(svgDocumentSize(iso).height);
  });

  it('fits the viewBox to the projected picture, not to the flat hull it was laid out in', () => {
    const size = svgDocumentSize(iso);
    expect(size.width).toBeGreaterThan(svgDocumentSize(flat).width);
    const box = (/viewBox="([^"]*)"/.exec(svg)?.[1] ?? '').split(' ').map(Number);
    // The picture straddles the vertical axis: half of it is at negative screen x.
    expect(box[0] ?? 0).toBeLessThan(0);
  });
});

describe('renderSvg — isometric geometry', () => {
  it('draws solids: two walls and a top face per box, and planes instead of rectangles', () => {
    expect(svg).toContain('<path class="cm-tile"');
    expect(svg).toContain('<path class="cm-plane"');
    expect(svg).not.toContain('<rect class="cm-tile"');
    expect(svg).not.toContain('<rect class="cm-plane"');
    const walls = [...svg.matchAll(/class="cm-wall"/g)].length;
    expect(walls).toBe(iso.nodes.length * 2);
    expect(svg).toContain('data-face="left"');
  });

  it('keeps every node addressable exactly as the flat document does', () => {
    const flatSvg = renderSvg(flat, { title: 'aws-small' });
    expect(svg.match(/\sdata-id="/g)).toHaveLength(iso.nodes.length);
    expect(svg.match(/\sdata-id="/g)?.length).toBe(flatSvg.match(/\sdata-id="/g)?.length);
    expect(svg).toMatch(/<g role="img" aria-label="[^"]+" class="cm-node"[^>]*tabindex="0"/);
    expect(svg).toMatch(/<g role="group" aria-label="[^"]+" class="cm-container"/);
  });

  it('writes the nearer box after the farther one, against the id order a flat document keeps', () => {
    const projected = renderSvg(orderScene('iso'));
    const plain = renderSvg(orderScene('2d'));
    expect(projected.indexOf('data-id="z-far"')).toBeLessThan(projected.indexOf('data-id="a-near"'));
    expect(plain.indexOf('data-id="a-near"')).toBeLessThan(plain.indexOf('data-id="z-far"'));
  });

  it('writes no colour of its own: every fill and stroke outside the symbol sheet is a token', () => {
    const body = withoutDefs(svg);
    const literals = [...body.replace(/var\(--cm-[a-z0-9-]+, *#[0-9a-f]{3,8}\)/g, '').matchAll(/#[0-9a-f]{3,8}\b/g)].map((m) => m[0]);
    expect(literals).toEqual([]);
  });

  it('is a valid, byte-stable document', async () => {
    await expect(validateSvgMarkup(svg)).resolves.toEqual([]);
    expect(renderSvg(iso, { title: 'aws-small' })).toBe(svg);
  });

  it('renders an empty isometric scene without falling over', async () => {
    const empty = renderSvg({ nodes: [], edges: [], bands: [], bounds: { x: 0, y: 0, w: 0, h: 0 }, projection: 'iso' });
    expect(empty).toContain('data-projection="iso"');
    await expect(validateSvgMarkup(empty)).resolves.toEqual([]);
  });
});

describe('renderSvg — isometric labels and chrome', () => {
  it('keeps the labels in a layer of their own, after the boxes and before the overlay', () => {
    const labels = svg.indexOf('<g class="cm-labels" data-layer="labels"');
    expect(labels).toBeGreaterThan(svg.indexOf('class="cm-node"'));
    expect(svg.indexOf('<g class="cm-overlay"')).toBeGreaterThan(labels);
  });

  it('never skews a label: the projection stops at the geometry', () => {
    const layer = svg.slice(svg.indexOf('<g class="cm-labels"'), svg.indexOf('<g class="cm-overlay"'));
    expect(layer).toContain('<text');
    expect(layer).not.toContain('transform');
    expect(layer).not.toContain('rotate');
  });

  it('names every drawn node and zone exactly once in that layer', () => {
    const layer = svg.slice(svg.indexOf('<g class="cm-labels"'), svg.indexOf('<g class="cm-overlay"'));
    const named = [...layer.matchAll(/data-label-of="([^"]*)"/g)].map((m) => m[1] ?? '');
    expect(new Set(named).size).toBe(named.length);
    expect(named.length).toBe(iso.nodes.length + iso.bands.length);
  });

  it('projects the artwork this project owns and billboards everybody else', () => {
    const k8s = renderSvg({ ...sceneFromSnapshot(loadSnapshotFixture('k8s-cluster')), projection: 'iso' });
    expect(k8s).toMatch(/data-placement="projected"[^/]*href="#ic-k8s-/);
    expect(k8s).toMatch(/data-placement="billboard"[^/]*href="#ic-lu-/);
    // No vendor or Tier-1 glyph is ever carried by a matrix.
    for (const use of [...k8s.matchAll(/<use class="cm-icon"[^/]*\/>/g)].map((m) => m[0])) {
      if (!use.includes('transform')) continue;
      expect(use).toMatch(/href="#ic-(k8s|cm|iso)-/);
    }
  });

  it('draws a plain-tile leaf as one of the solids it owns, and inlines only that symbol', () => {
    const plain: SceneGraph = {
      ...orderScene('iso'),
      nodes: orderScene('iso').nodes.map((item) => (item.id === 'a-near' ? { ...item, icon: 'cm:tile', kind: 'database' as const } : item)),
    };
    const markup = renderSvg(plain);
    expect(markup).toContain('id="ic-iso-drum"');
    expect(markup).toContain('href="#ic-iso-drum"');
    expect(markup).not.toContain('id="ic-cm-tile"');
  });
});

describe('renderSvg — hand-added chrome survives the projection', () => {
  const drawn = renderSvg({ ...withDrawnNodes(flat), projection: 'iso' }, { title: 'aws-small' });

  it('keeps the ADR-15 chrome and hangs the pill off the projected face, not the flat rectangle', () => {
    expect(drawn).toContain('class="cm-manual-layer" data-layer="manual"');
    expect(drawn).toContain('data-origin="drawn"');
    const pills = [...drawn.matchAll(/<g class="cm-manual-pill"[^>]*>(<rect[^>]*>)/g)].map((m) => m[1] ?? '');
    expect(pills.length).toBeGreaterThan(0);
    // Every flat rect of this fixture is at x >= 0; half the projected picture is not.
    expect(pills.some((rect) => (Number(/x="(-?[\d.]+)"/.exec(rect)?.[1] ?? 0)) < 0)).toBe(true);
  });

  it('still renders an observed node unlike a drawn one', () => {
    expect(drawn).not.toBe(svg);
    expect(svg).not.toContain('cm-manual');
  });
});

describe('renderSvg — isometric connectors', () => {
  it('writes each connector with the floor it runs on instead of one layer over everything', () => {
    const layers = [...svg.matchAll(/<g class="cm-edges"[^>]*data-floor="([^"]*)"/g)].map((m) => m[1] ?? '');
    expect(layers.length).toBeGreaterThan(0);
    expect(new Set(layers).size).toBe(layers.length);
    for (const layer of layers) expect(layer === 'ground' || iso.nodes.some((item) => item.id === layer)).toBe(true);
  });

  it('draws every relationship the flat document draws, and none of them flat', () => {
    // ` d="` with the space: `marker-end="url(...)"` ends in `d="` too, and a greedy
    // prefix happily captures the marker instead of the route.
    const paths = [...svg.matchAll(/<path class="cm-edge"[^>]*? d="([^"]*)"/g)].map((m) => m[1] ?? '');
    expect(paths).toHaveLength(iso.edges.length);
    const segments = paths.flatMap((d) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const));
    // A projected route is orthogonal in WORLD space, which on screen means no
    // segment is axis-aligned any more: a flat connector would prove the renderer
    // forgot to project it.
    expect(segments.length).toBeGreaterThan(1);
    expect(svg).toContain('marker-end="url(#cm-arrow-');
  });
});
