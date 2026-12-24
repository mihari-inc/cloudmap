// SPDX-License-Identifier: MIT

/**
 * Painter order: the hard part of an isometric renderer, and the one whose
 * failures do not look like failures.
 *
 * WHY AN ORDER AT ALL. SVG has no depth buffer. Whatever is written last is what
 * a reader sees, so the ONLY thing standing between a correct picture and a
 * visibly broken one is the sequence the shapes are written in. A box written too
 * early is hidden by a box it stands in front of, and the result reads as a
 * rendering glitch - a tile that "lost its front", a connector that "went
 * missing" - rather than as the sort bug it is. That is why this is its own
 * module with its own tests.
 *
 * WHY X + Y, THEN Z. The camera looks down the `(1, 1, 1)` world diagonal
 * (`./project.ts`), so depth along the view direction grows with `X + Y + Z`: a
 * cell one step further along X or along Y is one step further from the eye. The
 * base key is therefore the FAR corner of a box, `rect.x + rect.y`, with `z` next
 * - a box standing on another is always painted after the one it stands on - and
 * the id last, so equal boxes come out in the same order on every run.
 *
 * WHY THE KEY IS NOT ENOUGH, with the case that proves it. Take a 1x1 tile at
 * `(5, 0)` and an 8x1 slab at `(0, 1)`: exactly what a shelf packer produces when
 * a container holds a row of instances above a load balancer. The far corners sum
 * to 5 and to 1, so the key paints the slab FIRST - yet every cell of the slab is
 * one row nearer the viewer than the tile, and the slab's top face covers the
 * tile's front wall. The sum key is a good heuristic, not a correct order, and an
 * elongated box is where it breaks.
 *
 * WHAT IS CORRECT. For axis-aligned boxes that do not overlap on the lattice,
 * `b` is in front of `a` when `b` is past `a` on one whole axis
 * ({@link isInFront}) - the separating-axis rule every isometric sorter uses. The
 * order here is that relation topologically sorted, walked in base-key order, so
 * the answer equals the key order wherever the key is already right and only
 * moves where it is provably wrong. Constraints are recorded only for pairs that
 * actually overlap on screen: two boxes on opposite diagonals satisfy the
 * relation BOTH ways, and a constraint between them would be a cycle over a pair
 * that can never hide each other.
 *
 * Coplanar note: two boxes at the same height with disjoint footprints can never
 * overlap on screen at all - the projection is a bijection on a plane. Every
 * occlusion in an isometric map therefore comes from HEIGHT: a top face lifted by
 * `z * kz` sliding over the wall of the box behind it.
 */
import type { Rect } from '../scene.js';
import type { IsoOptions } from './project.js';
import { isoBoxBounds } from './project.js';

/**
 * A drawable volume: a lattice rectangle, the elevation of its TOP face and how
 * far it hangs below that face. Top-face elevation rather than base elevation
 * because the top face is what every other module draws and measures - a floor IS
 * its top face, and its walls are what hangs under it.
 */
export interface IsoBox {
  readonly id: string;
  readonly rect: Rect;
  /** Elevation of the top face, in world units. */
  readonly z: number;
  /** How far the volume hangs below its top face; `0` for a flat decoration. */
  readonly height: number;
}

/**
 * Above this many siblings the pairwise refinement stands down and the base key
 * decides alone. The refinement is O(n^2), and a container with that many direct
 * children has been through the summariser (`../../layout/summarise.ts`) in every
 * real estate - paying quadratic time on a pathological one would trade a rare
 * mis-paint for a renderer that stops answering.
 */
export const PAIRWISE_CAP = 512;

/** Depth of a box along the view diagonal: the far corner of its footprint. */
export const isoDepthKey = (box: IsoBox): number => box.rect.x + box.rect.y;

/**
 * Screen-space boxes that share more than a hairline; the guard that keeps the
 * relation acyclic. The epsilon is not decoration: two boxes that meet exactly
 * along one projected edge come out of the arithmetic overlapping by 2e-16, and
 * that phantom overlap is enough to record a constraint between a pair that can
 * never hide each other.
 */
const OVERLAP_EPSILON = 1e-6;

const overlapOnScreen = (a: IsoBox, b: IsoBox, options: IsoOptions): boolean => {
  const ra = isoBoxBounds(a.rect, a.z, a.height, options);
  const rb = isoBoxBounds(b.rect, b.z, b.height, options);
  return (
    ra.x + OVERLAP_EPSILON < rb.x + rb.w && rb.x + OVERLAP_EPSILON < ra.x + ra.w && ra.y + OVERLAP_EPSILON < rb.y + rb.h && rb.y + OVERLAP_EPSILON < ra.y + ra.h
  );
};

/**
 * Whether `near` is in front of `far`: past it along X, past it along Y, or
 * standing on top of it. The separating-axis rule, and the only definition of
 * "in front" in the engine.
 */
export const isInFront = (near: IsoBox, far: IsoBox): boolean =>
  near.rect.x >= far.rect.x + far.rect.w || near.rect.y >= far.rect.y + far.rect.h || near.z - near.height >= far.z;

/** Base order: depth key, then height, then id - total, and deterministic. */
const byKey = (a: IsoBox, b: IsoBox): number => isoDepthKey(a) - isoDepthKey(b) || a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Orders boxes back to front: the sequence they must be written in for a reader to
 * see the scene the coordinates describe.
 *
 * @param boxes - The volumes to order; never mutated.
 * @param options - Projection options, so the screen-overlap guard measures the
 *   ratio the document is actually drawn in.
 * @returns The same items, re-ordered - farthest first, nearest last.
 */
export const painterOrder = <T extends IsoBox>(boxes: readonly T[], options: IsoOptions = {}): readonly T[] => {
  const base = [...boxes].sort(byKey);
  if (base.length < 2 || base.length > PAIRWISE_CAP) return base;

  // `blockers[i]` counts the boxes that must be painted before `base[i]`; `after[i]`
  // names the boxes that must wait for it.
  const blockers = new Array<number>(base.length).fill(0);
  const after: number[][] = base.map(() => []);
  for (let i = 0; i < base.length; i += 1) {
    for (let j = i + 1; j < base.length; j += 1) {
      const a = base[i] as T;
      const b = base[j] as T;
      if (!overlapOnScreen(a, b, options)) continue;
      const bInFront = isInFront(b, a);
      const aInFront = isInFront(a, b);
      if (bInFront === aInFront) continue;
      const [first, second] = bInFront ? [i, j] : [j, i];
      (after[first] as number[]).push(second);
      blockers[second] = (blockers[second] ?? 0) + 1;
    }
  }

  const done = new Array<boolean>(base.length).fill(false);
  const out: T[] = [];
  for (let step = 0; step < base.length; step += 1) {
    // First free box in base order: the key decides wherever it is not contradicted,
    // so the output is stable and reads like the key order.
    let pick = base.findIndex((_, i) => !(done[i] ?? false) && (blockers[i] ?? 0) === 0);
    // A residual cycle would leave nothing free; the key breaks it rather than
    // dropping a box out of the document.
    if (pick === -1) pick = base.findIndex((_, i) => !(done[i] ?? false));
    if (pick === -1) break;
    done[pick] = true;
    out.push(base[pick] as T);
    for (const next of after[pick] ?? []) blockers[next] = (blockers[next] ?? 1) - 1;
  }
  return out;
};
