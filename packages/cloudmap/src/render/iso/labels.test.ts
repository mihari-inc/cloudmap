// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { measureText } from '../metrics.js';
import type { SceneNode } from '../scene.js';
import { isoElevation } from './planes.js';
import { ISO_LABEL_FONT, ISO_TITLE_FONT, containerTitle, leafLabel, renderIsoLabels } from './labels.js';

const node = (id: string, label: string, rect: SceneNode['rect'], depth = 1): SceneNode => ({
  id,
  kind: 'instance',
  rect,
  depth,
  parentId: null,
  icon: 'lu:box',
  label,
  badges: [],
});

const SHORT = 'web-1';
const LONG = 'prod-eu-west-1-payments-api-green-deployment-instance-0007';

describe('isometric labels', () => {
  it('keeps every label horizontal: an isometric label that follows the projection is unreadable', () => {
    const labels = [
      leafLabel(node('a', LONG, { x: 0, y: 0, w: 2, h: 2 }), isoElevation(0), {}),
      containerTitle(node('c', LONG, { x: 0, y: 0, w: 8, h: 6 }, 0), isoElevation(0), {}),
    ];
    const markup = renderIsoLabels(labels);
    expect(markup).toContain('<text');
    expect(markup).not.toContain('transform');
    expect(markup).not.toContain('rotate');
    expect(markup).not.toContain('matrix');
    expect(markup).not.toContain('skew');
  });

  it('ellipsises a long name on real advance widths instead of overflowing its tile', () => {
    const label = leafLabel(node('a', LONG, { x: 0, y: 0, w: 2, h: 2 }), isoElevation(0), { tile: 12 });
    expect(label.text).not.toBe(LONG);
    expect(label.text).toContain('…');
    expect(measureText(label.text, ISO_LABEL_FONT)).toBeLessThanOrEqual(label.width);
    // The budget is the rhombus the tile actually projects to, not a guess.
    expect(label.width).toBeGreaterThan(0);
  });

  it('leaves a name that fits exactly as it is', () => {
    const label = leafLabel(node('a', SHORT, { x: 0, y: 0, w: 4, h: 4 }, 1), isoElevation(0), { tile: 24 });
    expect(label.text).toBe(SHORT);
  });

  it('centres a leaf label under its tile and a container title above its plane', () => {
    const rect = { x: 2, y: 2, w: 4, h: 4 };
    const leaf = leafLabel(node('a', SHORT, rect), isoElevation(0), { tile: 10 });
    const title = containerTitle(node('c', SHORT, rect, 0), isoElevation(0), { tile: 10 });
    // Both sit on the vertical axis of the rhombus; the title above its far corner,
    // the leaf label below its near one.
    expect(leaf.anchor[0]).toBeCloseTo(title.anchor[0], 6);
    expect(leaf.anchor[1]).toBeGreaterThan(title.anchor[1]);
  });

  it('renders a title on a chip so it stays legible over the plane behind it', () => {
    const markup = renderIsoLabels([containerTitle(node('c', SHORT, { x: 0, y: 0, w: 6, h: 6 }, 0), isoElevation(0), {})]);
    const chip = markup.indexOf('class="cm-label-chip"');
    expect(chip).toBeGreaterThan(-1);
    expect(markup.indexOf('<text')).toBeGreaterThan(chip);
    expect(markup).toContain('text-anchor="middle"');
  });

  it('escapes a host string instead of letting it close the element', () => {
    const markup = renderIsoLabels([leafLabel(node('a', '</text><script>x</script>', { x: 0, y: 0, w: 6, h: 6 }), 0, { tile: 24 })]);
    expect(markup).not.toContain('<script');
    expect(markup).toContain('&lt;/text&gt;');
    expect([...markup.matchAll(/<text/g)]).toHaveLength(1);
  });

  it('draws nothing for an empty label list and nothing for an empty name', () => {
    expect(renderIsoLabels([])).toBe('');
    expect(renderIsoLabels([leafLabel(node('a', '', { x: 0, y: 0, w: 2, h: 2 }), 0, {})])).toBe('');
    expect(ISO_TITLE_FONT).toBeGreaterThan(0);
  });
});
