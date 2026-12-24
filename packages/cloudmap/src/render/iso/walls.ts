// SPDX-License-Identifier: MIT

/**
 * Walls: the two vertical faces that turn a plane into a solid.
 *
 * WHICH TWO. A box has four sides and the camera of `./project.ts` sees exactly
 * two of them - the `+X` face and the `+Y` face, the ones whose normals point
 * towards the eye. The other two are behind the volume and are never drawn: an
 * isometric renderer that emits all four pays double for markup a reader cannot
 * see, and the hidden pair would paint over the visible one.
 *
 * WHERE THEY HANG. Both start from the near corner of the top face and run down
 * by `height`: the `+X` face from the RIGHT corner to the near one (the right-hand
 * side of the screen silhouette) and the `+Y` face from the near corner to the
 * LEFT one. Naming them `right` and `left` is therefore a statement about the
 * screen, not about the lattice, and it is what lets `./planes.ts` hand out two
 * different shades without either module knowing the camera angle.
 *
 * WHY NO STROKE. The faces already differ by one stop of the surface ramp, and a
 * boundary on every one of them turns a map of two hundred boxes into a wire
 * drawing. The top face carries the only stroke - which is also the one that
 * carries STATUS, so a degraded box still reads at a glance.
 */
import type { Rect } from '../scene.js';
import type { IsoFaces } from './planes.js';
import type { IsoOptions } from './project.js';
import { isoCorners, pathOf } from './project.js';

/**
 * The two visible side faces of the volume whose top face is `rect` at `z`.
 *
 * @param rect - Footprint of the volume in scene units.
 * @param z - Elevation of its TOP face.
 * @param height - How far it hangs below that face; `0` draws nothing.
 * @param faces - Fills from {@link IsoFaces}; only `left` and `right` are used.
 * @param cls - Class put on both faces, so a host can style walls as one thing.
 * @param options - Projection options.
 * @returns Two `<path>` elements, or the empty string for a flat volume.
 */
export const renderWalls = (rect: Rect, z: number, height: number, faces: IsoFaces, cls: string, options: IsoOptions): string => {
  if (height <= 0) return '';
  const top = isoCorners(rect, z, options);
  const foot = isoCorners(rect, z - height, options);
  const left = pathOf([top.bottom, top.left, foot.left, foot.bottom], true);
  const right = pathOf([top.right, top.bottom, foot.bottom, foot.right], true);
  return (
    `<path class="${cls}" data-face="left" d="${left}" fill="${faces.left}"/>` + `<path class="${cls}" data-face="right" d="${right}" fill="${faces.right}"/>`
  );
};
