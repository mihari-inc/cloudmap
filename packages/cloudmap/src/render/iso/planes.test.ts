// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { COLOR_TOKENS } from '../tokens.js';
import { ISO_LEVEL, containerFaces, isoElevation, isoGround, renderBandPlane, renderPlaneTop, renderTileTop, tileFaces } from './planes.js';
import { renderWalls } from './walls.js';

const RECT = { x: 0, y: 0, w: 4, h: 3 } as const;

/** Every colour literal outside a `var(--cm-*, …)` fallback: the check the house rule turns on. */
const looseLiterals = (markup: string): readonly string[] =>
  [...markup.replace(/var\(--cm-[a-z0-9-]+, *#[0-9a-f]{3,8}\)/g, '').matchAll(/#[0-9a-f]{3,8}\b/g)].map((m) => m[0]);

const fills = (markup: string): readonly string[] => [...markup.matchAll(/fill="([^"]*)"/g)].map((m) => m[1] ?? '');

const indexOfSurface = (fill: string): number => Number(/--cm-surface-(\d)/.exec(fill)?.[1] ?? '-1');

describe('isometric planes', () => {
  it('lifts each containment level by exactly one slab', () => {
    expect(isoElevation(1) - isoElevation(0)).toBe(ISO_LEVEL);
    // A node at depth d stands on the top face of its parent, which is at depth d - 1.
    expect(isoGround(2)).toBe(isoElevation(1));
  });

  it('draws a plane as one closed four-corner path filled from the surface ramp', () => {
    const markup = renderPlaneTop(RECT, isoElevation(0), 0, {});
    expect(markup).toContain('class="cm-plane"');
    expect(/ d="M [^"]*Z"/.test(markup)).toBe(true);
    expect([...markup.matchAll(/ L /g)]).toHaveLength(3);
    expect(fills(markup).every((fill) => fill.startsWith('var(--cm-surface-'))).toBe(true);
    expect(looseLiterals(markup)).toEqual([]);
  });

  it('paints the top face lighter than either wall, so the light reads as coming from above', () => {
    const faces = containerFaces(1);
    expect(indexOfSurface(faces.top)).toBeGreaterThan(indexOfSurface(faces.left));
    expect(indexOfSurface(faces.left)).toBeGreaterThan(indexOfSurface(faces.right));
  });

  it('maps nesting depth onto the existing surface-0..5 ramp and never past its ends', () => {
    for (const depth of [0, 1, 2, 3, 4, 9, -2]) {
      for (const fill of [containerFaces(depth).top, containerFaces(depth).left, containerFaces(depth).right]) {
        const index = indexOfSurface(fill);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThanOrEqual(5);
        expect(fill).toBe(`var(--cm-surface-${String(index)}, ${COLOR_TOKENS[`surface-${String(index)}`] ?? ''})`);
      }
    }
    // A deeper container is a lighter plane: the ramp is what says "further in".
    expect(indexOfSurface(containerFaces(2).top)).toBeGreaterThanOrEqual(indexOfSurface(containerFaces(1).top));
  });

  it('gives a leaf tile the tile fill on top and darker walls under it', () => {
    const faces = tileFaces(2);
    expect(faces.top).toBe(`var(--cm-tile, ${COLOR_TOKENS['tile'] ?? ''})`);
    expect(indexOfSurface(faces.left)).toBeGreaterThanOrEqual(indexOfSurface(faces.right));
  });

  it('strokes the tile top with the status colour a caller passes and nothing else', () => {
    const markup = renderTileTop(RECT, 30, tileFaces(1), {}, `var(--cm-signal-down, ${COLOR_TOKENS['signal-down'] ?? ''})`, ' stroke-dasharray="4 3"');
    expect(markup).toContain('class="cm-tile"');
    expect(markup).toContain('stroke="var(--cm-signal-down');
    expect(markup).toContain('stroke-dasharray="4 3"');
    expect(looseLiterals(markup)).toEqual([]);
  });

  it('draws a zone band as a flat quad in the band fill, with no wall under it', () => {
    const markup = renderBandPlane({ containerId: 'vpc', zone: 'eu-west-1a', rect: RECT }, isoElevation(0), {});
    expect(markup).toContain('data-zone="eu-west-1a"');
    expect(markup).toContain(`fill="var(--cm-band, ${COLOR_TOKENS['band'] ?? ''})"`);
    expect(markup).not.toContain('cm-wall');
    expect(looseLiterals(markup)).toEqual([]);
  });
});

describe('isometric walls', () => {
  const walls = renderWalls(RECT, isoElevation(0), ISO_LEVEL, containerFaces(0), 'cm-wall', {});

  it('hangs exactly two faces under the plane, one per visible side', () => {
    expect([...walls.matchAll(/class="cm-wall"/g)]).toHaveLength(2);
    expect(walls).toContain('data-face="right"');
    expect(walls).toContain('data-face="left"');
    expect([...walls.matchAll(/Z"/g)]).toHaveLength(2);
  });

  it('shades the two sides differently, from the ramp alone', () => {
    const [left, right] = fills(walls);
    expect(left).not.toBe(right);
    expect(looseLiterals(walls)).toEqual([]);
  });

  it('draws nothing at all for a wall of no height', () => {
    expect(renderWalls(RECT, isoElevation(0), 0, containerFaces(0), 'cm-wall', {})).toBe('');
  });
});
