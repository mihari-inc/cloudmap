// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { Rect } from '../render/scene.js';
import { BAND_LABEL_GUTTER, BAND_PADDING, bandChildrenOf, buildBands, honestBands, lyingBandContainers } from './bands.js';

const rect = (x: number, y: number, w = 120, h = 64): Rect => ({ x, y, w, h });

/** A VPC wide enough that no band is ever clipped by its container. */
const containers = new Map<string, Rect>([['vpc', rect(0, 0, 1000, 1000)]]);

const child = (id: string, zone: string, r: Rect) => ({ id, containerId: 'vpc', zone, rect: r });

describe('buildBands', () => {
  it('wraps a zone in padding and keeps a gutter for its label', () => {
    const [band] = buildBands([child('a0', 'eu-west-1a', rect(100, 100))], containers, ['vpc']);
    expect(band?.rect).toEqual({
      x: 100 - BAND_PADDING,
      y: 100 - BAND_LABEL_GUTTER,
      w: 120 + 2 * BAND_PADDING,
      h: 64 + BAND_LABEL_GUTTER + BAND_PADDING,
    });
  });

  it('emits one band per zone, sorted by container then zone', () => {
    const bands = buildBands(
      [child('b0', 'eu-west-1b', rect(400, 100)), child('a0', 'eu-west-1a', rect(100, 100))],
      containers,
      ['vpc'],
    );
    expect(bands.map((b) => b.zone)).toEqual(['eu-west-1a', 'eu-west-1b']);
  });

  it('clips a band to its container', () => {
    const [band] = buildBands([child('a0', 'z', rect(0, 0))], new Map([['vpc', rect(0, 0, 60, 30)]]), ['vpc']);
    expect(band?.rect).toEqual({ x: 0, y: 0, w: 60, h: 30 });
  });
});

describe('lyingBandContainers', () => {
  it('accepts zones laid out side by side', () => {
    const children = [child('a0', 'eu-west-1a', rect(100, 100)), child('b0', 'eu-west-1b', rect(400, 100))];
    expect(lyingBandContainers(buildBands(children, containers, ['vpc']), children)).toEqual([]);
  });

  it('rejects two bands of one container that share area', () => {
    // Interleaved down one column: each zone's bounding box swallows the other's.
    const children = [
      child('a0', 'eu-west-1a', rect(100, 100)),
      child('b0', 'eu-west-1b', rect(100, 200)),
      child('a1', 'eu-west-1a', rect(100, 300)),
    ];
    expect(lyingBandContainers(buildBands(children, containers, ['vpc']), children)).toEqual(['vpc']);
  });

  it('rejects a band that covers a child of another zone', () => {
    // Disjoint bounding boxes are not enough: b0 sits inside the a band's rows.
    const children = [
      child('a0', 'eu-west-1a', rect(100, 100)),
      child('a1', 'eu-west-1a', rect(400, 100)),
      child('b0', 'eu-west-1b', rect(250, 100)),
    ];
    const bands = buildBands(children, containers, ['vpc']);
    expect(lyingBandContainers(bands, children)).toEqual(['vpc']);
  });

  it('drops every band of a lying container and keeps the honest ones', () => {
    const children = [
      child('a0', 'eu-west-1a', rect(100, 100)),
      child('b0', 'eu-west-1b', rect(100, 200)),
      child('a1', 'eu-west-1a', rect(100, 300)),
      { id: 'c0', containerId: 'other', zone: 'eu-west-1c', rect: rect(10, 10) },
    ];
    const rects = new Map([...containers, ['other', rect(0, 0, 500, 500)]]);
    expect(honestBands(children, rects, ['vpc', 'other']).map((b) => b.containerId)).toEqual(['other']);
  });
});

describe('bandChildrenOf', () => {
  it('keeps only zoned children of the named containers that were laid out', () => {
    const nodes = [
      { id: 'a0', parentId: 'vpc', zone: 'eu-west-1a' },
      { id: 'gw', parentId: 'vpc' },
      { id: 'x0', parentId: 'other', zone: 'eu-west-1a' },
      { id: 'ghost', parentId: 'vpc', zone: 'eu-west-1a' },
      { id: 'root', parentId: null, zone: 'eu-west-1a' },
    ];
    const rects = new Map([
      ['a0', rect(0, 0)],
      ['gw', rect(0, 0)],
      ['x0', rect(0, 0)],
      ['root', rect(0, 0)],
    ]);
    expect(bandChildrenOf(nodes, rects, ['vpc']).map((c) => c.id)).toEqual(['a0']);
  });
});
