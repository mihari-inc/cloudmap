// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Rect } from '../scene.js';
import { isoBoxBounds } from './project.js';
import type { IsoBox } from './painter.js';
import { isInFront, isoDepthKey, painterOrder } from './painter.js';

/** A box standing on the ground: its top face one unit up, its walls reaching back down to zero. */
const box = (id: string, rect: Rect, z = 1, height = 1): IsoBox => ({ id, rect, z, height });

const ids = (boxes: readonly IsoBox[]): readonly string[] => boxes.map((b) => b.id);

/** The sort the header argues against: the raw `X + Y` of the far corner, nothing else. */
const naiveSum = (boxes: readonly IsoBox[]): readonly IsoBox[] => [...boxes].sort((a, b) => isoDepthKey(a) - isoDepthKey(b) || a.id.localeCompare(b.id));

/** The other intuitive-and-wrong sort: by how high the box lands on screen. */
const naiveScreenY = (boxes: readonly IsoBox[]): readonly IsoBox[] =>
  [...boxes].sort((a, b) => isoBoxBounds(a.rect, a.z, a.height).y - isoBoxBounds(b.rect, b.z, b.height).y || a.id.localeCompare(b.id));

/**
 * Screen boxes that share a VISIBLE area. The margin is a thousand times the
 * module's own epsilon on purpose: the property below may only demand an order
 * for pairs the implementation certainly considered, and two boxes meeting along
 * one projected edge overlap by a rounding error, not by pixels.
 */
const VISIBLE_OVERLAP = 1e-3;

const overlapsOnScreen = (a: IsoBox, b: IsoBox): boolean => {
  const [ra, rb] = [isoBoxBounds(a.rect, a.z, a.height), isoBoxBounds(b.rect, b.z, b.height)];
  return (
    ra.x + VISIBLE_OVERLAP < rb.x + rb.w && rb.x + VISIBLE_OVERLAP < ra.x + ra.w && ra.y + VISIBLE_OVERLAP < rb.y + rb.h && rb.y + VISIBLE_OVERLAP < ra.y + ra.h
  );
};

describe('painterOrder', () => {
  it('paints the box in front last where the plain X + Y sort paints it first', () => {
    // A row of tiles over a wide slab - what a shelf packer produces every time a
    // container holds instances above a load balancer. The slab starts at X = 0, so
    // its far corner sums to 1 and the tile's to 5, yet the slab is a whole row
    // NEARER the viewer and covers the tile's front wall.
    const tile = box('tile', { x: 5, y: 0, w: 1, h: 1 });
    const slab = box('slab', { x: 0, y: 1, w: 8, h: 1 });
    expect(overlapsOnScreen(tile, slab)).toBe(true);
    expect(ids(naiveSum([tile, slab]))).toEqual(['slab', 'tile']);
    expect(ids(painterOrder([tile, slab]))).toEqual(['tile', 'slab']);
  });

  it('paints a near tower last where sorting by screen position paints it first', () => {
    // The tower is nearer AND taller, so its top lands highest on screen: a sort by
    // screen Y puts it first and the far tile is then painted over its face.
    const tower = box('tower', { x: 4, y: 4, w: 1, h: 1 }, 9, 9);
    const far = box('far', { x: 0, y: 0, w: 1, h: 1 });
    expect(overlapsOnScreen(tower, far)).toBe(true);
    expect(ids(naiveScreenY([tower, far]))).toEqual(['tower', 'far']);
    expect(ids(painterOrder([tower, far]))).toEqual(['far', 'tower']);
  });

  it('paints a box standing on another after the one it stands on', () => {
    const floor = box('floor', { x: 0, y: 0, w: 4, h: 4 }, 0, 1);
    const stacked = box('stacked', { x: 1, y: 1, w: 1, h: 1 }, 1, 1);
    expect(isInFront(stacked, floor)).toBe(true);
    expect(ids(painterOrder([stacked, floor]))).toEqual(['floor', 'stacked']);
  });

  it('never paints an occluded box after the box that occludes it', () => {
    const arbBox = fc
      .record({ x: fc.integer({ min: 0, max: 12 }), y: fc.integer({ min: 0, max: 12 }), w: fc.integer({ min: 1, max: 6 }), h: fc.integer({ min: 1, max: 6 }) });
    fc.assert(
      fc.property(fc.array(arbBox, { minLength: 2, maxLength: 9 }), (rects) => {
        // Disjoint footprints only: two boxes that overlap on the lattice are a packer
        // bug, never a painter one.
        const boxes: IsoBox[] = [];
        rects.forEach((rect, i) => {
          const candidate = box(`b${String(i)}`, rect);
          const clash = boxes.some((other) => rect.x < other.rect.x + other.rect.w && other.rect.x < rect.x + rect.w && rect.y < other.rect.y + other.rect.h && other.rect.y < rect.y + rect.h);
          if (!clash) boxes.push(candidate);
        });
        const order = painterOrder(boxes);
        const at = new Map(order.map((b, i) => [b.id, i]));
        for (const near of boxes) {
          for (const far of boxes) {
            // Mutual claims are the diagonal pair the module documents: they touch on a
            // line at most, and the key - not the relation - decides them.
            if (near.id === far.id || isInFront(far, near) || !isInFront(near, far) || !overlapsOnScreen(near, far)) continue;
            expect((at.get(near.id) ?? 0) > (at.get(far.id) ?? 0), `${near.id} must be painted after ${far.id}`).toBe(true);
          }
        }
      }),
      { numRuns: 60 },
    );
  });

  it('is a pure, deterministic function of the boxes and not of their array order', () => {
    const boxes = [box('a', { x: 0, y: 0, w: 1, h: 1 }), box('b', { x: 3, y: 1, w: 2, h: 1 }), box('c', { x: 1, y: 4, w: 1, h: 1 })];
    const forward = ids(painterOrder(boxes));
    expect(ids(painterOrder([...boxes].reverse()))).toEqual(forward);
    expect(ids(painterOrder(boxes))).toEqual(forward);
    expect(ids(boxes)).toEqual(['a', 'b', 'c']);
  });

  it('falls back on the depth key when two boxes claim to be in front of each other', () => {
    // Diagonally separated boxes satisfy the relation both ways; the screen-overlap
    // guard drops both constraints, and the deterministic key decides.
    const left = box('left', { x: 0, y: 5, w: 1, h: 1 });
    const right = box('right', { x: 5, y: 0, w: 1, h: 1 });
    expect(overlapsOnScreen(left, right)).toBe(false);
    expect(ids(painterOrder([right, left]))).toEqual(ids(painterOrder([left, right])));
  });
});
