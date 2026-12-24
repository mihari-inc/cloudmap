// SPDX-License-Identifier: MIT

/**
 * Which icons may be PROJECTED onto a face, and which are placed as billboards.
 *
 * THIS IS A LICENCE RULE BEFORE IT IS A DRAWING RULE. Skewing an icon onto the
 * top of a box is not "placing" it - the shape a reader sees is a transformed
 * version of somebody else's drawing, which is the definition of a derivative
 * work. Cloudmap takes no view on whether a given vendor's terms allow that, and
 * a project that ships an open-source tarball cannot afford to guess, so the rule
 * is drawn tight:
 *
 * - `iso:` and `cm:` are cloudmap's OWN artwork (`./tiles.ts`, `../tier1.ts`),
 *   MIT, and are projected;
 * - `k8s:` is the Kubernetes Icons Set, vendored under Apache-2.0 with its own
 *   LICENSE and a per-file manifest (`../k8s/`), which permits modified forms -
 *   so those are projected too;
 * - everything else - Lucide, Carbon, and every vendor set a host registers at
 *   runtime - is drawn FLAT, FACING THE VIEWER, at its original aspect. A
 *   billboard is the unmodified artwork, placed in the scene; nothing about it is
 *   a derivative.
 *
 * The rule is a deny-by-default one: an icon set nobody listed here billboards,
 * including a malformed ref. That is also the reading a reader benefits from -
 * a vendor logo stays the shape people recognise instead of becoming a lozenge.
 */
import type { Rect } from '../../render/scene.js';
import type { IsoOptions } from '../../render/iso/project.js';
import { isoConstants, isoCorners } from '../../render/iso/project.js';
import type { IconRef } from '../symbol.js';
import { parseIconRef } from '../symbol.js';

/** How an icon is put on a box: skewed onto its top face, or flat and facing the viewer. */
export type IsoIconPlacement = 'projected' | 'billboard';

/** Icon sets whose artwork this project may transform: its own, and the Apache-2.0 Kubernetes set. */
export const PROJECTABLE_ICON_SETS: ReadonlySet<string> = Object.freeze(new Set(['cm', 'iso', 'k8s']));

/** Placement of an icon ref; anything unrecognised billboards. */
export const isoIconPlacement = (ref: IconRef): IsoIconPlacement => {
  const parsed = parseIconRef(ref);
  return parsed !== undefined && PROJECTABLE_ICON_SETS.has(parsed.set) ? 'projected' : 'billboard';
};

/**
 * Six decimals, never an exponent. A matrix coefficient is a SCALE, so the two
 * decimals the rest of the writer rounds to would move a glyph by percents of its
 * own size; a coefficient that rounds away to nothing prints as a plain zero
 * rather than as `1e-9`, which no SVG parser is obliged to read.
 */
const coefficient = (value: number): string => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return Number.isFinite(rounded) && rounded !== 0 ? String(rounded) : '0';
};

/**
 * The `transform` that lays a `size` x `size` icon square flat onto the top face
 * of `rect` at height `z`.
 *
 * The glyph's own `u` axis is sent along the lattice `+X` direction and its `v`
 * axis along `+Y`, so the drawing lies on the floor plane exactly as the box's own
 * top face does - one affine map, no rotation of the artwork inside it, no
 * per-point projection.
 *
 * @param rect - Footprint of the box, in scene units.
 * @param z - Elevation of the face the icon is laid on.
 * @param size - Side of the icon's own coordinate square (its `viewBox` side).
 * @param options - Projection options.
 * @returns An SVG `matrix(...)` string.
 */
export const isoIconMatrix = (rect: Rect, z: number, size: number, options: IsoOptions): string => {
  const { kx, ky } = isoConstants(options);
  const tile = options.tile ?? 1;
  const side = size === 0 ? 1 : size;
  const alongX = (rect.w / side) * tile;
  const alongY = (rect.h / side) * tile;
  const origin = isoCorners(rect, z, options).top;
  const parts = [alongX * kx, alongX * ky, -alongY * kx, alongY * ky, origin[0], origin[1]];
  return `matrix(${parts.map(coefficient).join(' ')})`;
};
