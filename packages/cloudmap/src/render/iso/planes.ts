// SPDX-License-Identifier: MIT

/**
 * Planes: the horizontal faces of an isometric map - a container's floor, a zone
 * band painted on it, and the top of a leaf box.
 *
 * ELEVATION IS CONTAINMENT. A 2D container is a rectangle around its children; an
 * isometric one is a SLAB they stand on, and nesting is the only thing that lifts
 * a slab: level `d` sits {@link ISO_LEVEL} world units above level `d - 1`. So
 * `isoElevation(d)` is where a container's top face lands, `isoGround(d)` is the
 * face everything at depth `d` stands on, and the two agree by construction -
 * `isoGround(d) === isoElevation(d - 1)`.
 *
 * COLOUR COMES FROM THE RAMP, AND ONLY FROM THE RAMP. A cube needs three distinct
 * shades or it reads flat, and the engine has exactly one legitimate source of
 * them: the `--cm-surface-0..5` tokens a host maps to its own theme. The three
 * faces of a container therefore take three consecutive stops of that ramp, top
 * highest:
 *
 *     top = surface(depth + 2)   left = surface(depth + 1)   right = surface(depth)
 *
 * In the shipped palette the ramp runs dark to light, so the top face is the
 * brightest - light from above, which is the only reading that makes a solid look
 * solid. Shifting the base up by two is what leaves room for the two walls at
 * depth 0 rather than collapsing every face of a root container onto `surface-0`.
 * A literal colour, or an opacity used as a shade, would both break a host theme;
 * neither appears here, and `../tokens.ts` stays the only file in the renderer
 * that knows what a colour looks like.
 */
import { escapeAttr, escapeLabel } from '../escape.js';
import type { Rect, SceneBand } from '../scene.js';
import { surfaceToken, token } from '../tokens.js';
import type { IsoOptions } from './project.js';
import { isoCorners, pathOf, quadPath } from './project.js';

/** World height of one containment level: how far a nested slab stands above its parent. */
export const ISO_LEVEL = 14;

/** World height of a leaf box. Tall enough to read as a volume, short enough not to hide its neighbour. */
export const ISO_BOX_HEIGHT = 26;

/** Stops the top face is shifted up the ramp, so both walls still have one of their own. */
export const ISO_FACE_SHIFT = 2;

/** The three fills of one volume. */
export interface IsoFaces {
  readonly top: string;
  readonly left: string;
  readonly right: string;
}

/** Top face of the container at `depth`, in world units. */
export const isoElevation = (depth: number): number => (depth + 1) * ISO_LEVEL;

/** The face everything at `depth` stands on: its parent's top face. */
export const isoGround = (depth: number): number => depth * ISO_LEVEL;

/** Faces of a container plane: three consecutive stops of the surface ramp, top highest. */
export const containerFaces = (depth: number): IsoFaces => ({
  top: surfaceToken(depth + ISO_FACE_SHIFT),
  left: surfaceToken(depth + ISO_FACE_SHIFT - 1),
  right: surfaceToken(depth + ISO_FACE_SHIFT - 2),
});

/**
 * Faces of a leaf box: the tile fill on top, surfaces under it.
 *
 * `tile` is lighter than every surface stop in the shipped palette, so a box
 * reads as standing ON its floor rather than cut into it, and its walls stay
 * darker than the floor they rise from.
 */
export const tileFaces = (depth: number): IsoFaces => ({
  top: token('tile'),
  left: surfaceToken(depth),
  right: surfaceToken(depth - 1),
});

/** One horizontal face as a closed path. */
const face = (rect: Rect, z: number, options: IsoOptions, cls: string, fill: string, stroke: string, dash: string, extra: string): string =>
  `<path class="${cls}"${extra} d="${pathOf(quadPath(isoCorners(rect, z, options)), true)}" fill="${fill}" stroke="${stroke}" stroke-width="1"${dash}/>`;

/** The top face of a container plane at `z`; `stroke` carries the node's status. */
export const renderPlaneTop = (rect: Rect, z: number, depth: number, options: IsoOptions, stroke: string = token('border'), dash = ''): string =>
  face(rect, z, options, 'cm-plane', containerFaces(depth).top, stroke, dash, '');

/** The top face of a leaf box at `z`; `faces` decides the fill, `stroke` the status. */
export const renderTileTop = (rect: Rect, z: number, faces: IsoFaces, options: IsoOptions, stroke: string = token('border'), dash = ''): string =>
  face(rect, z, options, 'cm-tile', faces.top, stroke, dash, '');

/**
 * A zone band: a flat quad painted on its container's floor, with no wall under
 * it. A band is decoration the layout engine never saw - giving it height would
 * claim the estate has a level it does not.
 */
export const renderBandPlane = (band: SceneBand, z: number, options: IsoOptions): string =>
  `<g class="cm-band" role="group" aria-label="Availability zone ${escapeLabel(band.zone, 64)}" data-zone="${escapeAttr(band.zone)}">` +
  face(band.rect, z, options, 'cm-band-plane', token('band'), token('band-border'), ' stroke-dasharray="4 4"', '') +
  `</g>`;
