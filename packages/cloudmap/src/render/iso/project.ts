// SPDX-License-Identifier: MIT

/**
 * The isometric transform, and the ONE place its constants live.
 *
 * WHERE THE NUMBERS COME FROM. An isometric view is an orthographic camera yawed
 * 45 degrees about the vertical axis and then pitched down by `asin(1/sqrt(3))`
 * = 35.264 degrees - the angle at which the three world axes come out equally
 * foreshortened. Multiplying the two rotations and dropping the depth row leaves
 * two rows, and those rows ARE the three constants:
 *
 * - `kx = cos(45) = sqrt(2)/2 = 0.7071` - half a cell of screen X per cell of
 *   `X - Y`;
 * - `ky = sin(35.264) * cos(45) = (1/sqrt(3)) * (sqrt(2)/2) = 1/sqrt(6) = 0.4082`
 *   - screen Y per cell of `X + Y`, i.e. how much a step "into" the picture
 *     lowers it;
 * - `kz = cos(35.264) = sqrt(2/3) = 0.8165` - screen Y per unit of height, the
 *   only term that moves a point UP.
 *
 *     sx = (X - Y) * kx * T
 *     sy = (X + Y) * ky * T - Z * kz * T
 *
 * (05-TECH-DOC.md section 4.1.) `T` is the tile size: world units are the layout
 * units of the scene, so `T = 1` renders a scene at its own scale.
 *
 * THE 2:1 FLAG. Pixel-art and most SaaS isometric maps do not use the true
 * camera: they use the dimetric ratio where the ground rhombus is exactly twice
 * as wide as it is high, because a 2:1 rhombus lands on whole pixels and its
 * edges stay crisp at any zoom. That is `ky = kx / 2` (a ground line at 26.565
 * degrees instead of 30) and nothing else - `kz` is deliberately left alone, so a
 * box of the same height reads the same in both modes and only the floor changes
 * shape.
 *
 * Both maps are AFFINE, which is the property the rest of the renderer leans on:
 * parallel grid lines stay parallel, a rectangle of cells stays a parallelogram,
 * and {@link unproject} recovers `(X, Y)` exactly from a screen point once `Z` is
 * known - which is what makes an isometric map pickable at all.
 */
import type { Rect } from '../scene.js';

/** A point of the world lattice: cell coordinates plus a height. */
export interface IsoPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A point of the SVG user space. */
export type ScreenPoint = readonly [number, number];

/** Which of the two isometric conventions a document is drawn in. */
export type IsoRatio = 'true' | '2:1';

/** The three constants of one convention. */
export interface IsoConstants {
  readonly kx: number;
  readonly ky: number;
  readonly kz: number;
}

/**
 * The only two constant sets in the engine. `true` is the real isometric camera;
 * `2:1` is the dimetric one whose ground rhombus is twice as wide as it is high.
 */
export const ISO_RATIOS: Readonly<Record<IsoRatio, IsoConstants>> = Object.freeze({
  true: Object.freeze({ kx: 0.7071, ky: 0.4082, kz: 0.8165 }),
  '2:1': Object.freeze({ kx: 0.7071, ky: 0.35355, kz: 0.8165 }),
});

/** World units per cell when a caller says nothing: the scene is already in layout units. */
export const DEFAULT_TILE = 1;

/** Everything the transform lets a caller decide. */
export interface IsoOptions {
  /** Which convention (default `true`, the real isometric camera). */
  readonly ratio?: IsoRatio | undefined;
  /** Size of one world unit in SVG user units (default {@link DEFAULT_TILE}). */
  readonly tile?: number | undefined;
}

/** The constants of `options`, resolved once so callers never branch on the ratio themselves. */
export const isoConstants = (options: IsoOptions = {}): IsoConstants => ISO_RATIOS[options.ratio ?? 'true'];

/** `(X, Y, Z) -> (sx, sy)`. Pure, and the only implementation of the formula. */
export const project = (point: IsoPoint, options: IsoOptions = {}): ScreenPoint => {
  const { kx, ky, kz } = isoConstants(options);
  const tile = options.tile ?? DEFAULT_TILE;
  return [(point.x - point.y) * kx * tile, (point.x + point.y) * ky * tile - point.z * kz * tile];
};

/**
 * `(sx, sy)` back to `(X, Y)` at a KNOWN height.
 *
 * A 3 -> 2 map has no inverse on its own; fixing `z` makes it a bijection, and
 * fixing `z` is what a viewer actually knows - a click lands on a floor whose
 * elevation the scene already carries. This is the picking half of the transform
 * and the property the round-trip test pins.
 */
export const unproject = (screen: ScreenPoint, z: number, options: IsoOptions = {}): IsoPoint => {
  const { kx, ky, kz } = isoConstants(options);
  const tile = options.tile ?? DEFAULT_TILE;
  const difference = screen[0] / (kx * tile);
  const sum = (screen[1] + z * kz * tile) / (ky * tile);
  return { x: (sum + difference) / 2, y: (sum - difference) / 2, z };
};

/**
 * The four screen corners of a lattice rectangle lifted to `z`, named by where
 * they land on screen rather than by their lattice coordinates: `top` is the far
 * corner `(x, y)`, `bottom` the near one `(x + w, y + h)`, and the two sides are
 * the ones a wall hangs from.
 */
export interface IsoQuad {
  readonly top: ScreenPoint;
  readonly right: ScreenPoint;
  readonly bottom: ScreenPoint;
  readonly left: ScreenPoint;
}

/** The rhombus a rectangle of cells projects to at height `z`. */
export const isoCorners = (rect: Rect, z: number, options: IsoOptions = {}): IsoQuad => ({
  top: project({ x: rect.x, y: rect.y, z }, options),
  right: project({ x: rect.x + rect.w, y: rect.y, z }, options),
  bottom: project({ x: rect.x + rect.w, y: rect.y + rect.h, z }, options),
  left: project({ x: rect.x, y: rect.y + rect.h, z }, options),
});

/** The corners of a quad in drawing order, as one closed SVG path. */
export const quadPath = (quad: IsoQuad): readonly ScreenPoint[] => [quad.top, quad.right, quad.bottom, quad.left];

/** Screen-space bounding box of a lattice rectangle at height `z`. */
export const isoScreenBounds = (rect: Rect, z: number, options: IsoOptions = {}): Rect => {
  const { top, right, bottom, left } = isoCorners(rect, z, options);
  const xs = [top[0], right[0], bottom[0], left[0]];
  const ys = [top[1], right[1], bottom[1], left[1]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

/** Screen-space bounding box of a whole box: its top face plus the `height` of wall under it. */
export const isoBoxBounds = (rect: Rect, z: number, height: number, options: IsoOptions = {}): Rect => {
  const top = isoScreenBounds(rect, z, options);
  const foot = isoScreenBounds(rect, z - height, options);
  const y = Math.min(top.y, foot.y);
  return { x: top.x, y, w: top.w, h: Math.max(top.y + top.h, foot.y + foot.h) - y };
};

/**
 * Two decimals at most, no `-0`, no exponent - the same rule the SVG writer holds
 * itself to, applied to projected coordinates so a document is byte-stable.
 */
export const isoNum = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

/** Screen points as one SVG path; `closed` appends the `Z` a face needs and a connector does not. */
export const pathOf = (points: readonly ScreenPoint[], closed: boolean): string => {
  const [head, ...tail] = points;
  if (head === undefined) return '';
  return `M ${isoNum(head[0])} ${isoNum(head[1])}${tail.map((p) => ` L ${isoNum(p[0])} ${isoNum(p[1])}`).join('')}${closed ? ' Z' : ''}`;
};
