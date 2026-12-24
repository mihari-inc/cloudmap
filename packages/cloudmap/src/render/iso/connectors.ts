// SPDX-License-Identifier: MIT

/**
 * Connectors: a routed path, projected, and put on the floor it belongs to.
 *
 * THE PATH IS ALREADY RIGHT. The points come from the grid router
 * (`../../layout/grid-router.ts`) or from ELK, and they are orthogonal IN WORLD
 * SPACE. Projecting them keeps them orthogonal in world space and turns the right
 * angles into the 120-degree corners an isometric drawing is made of - which is
 * why nothing here re-squares anything. The 2D writer's `orthogonalPoints` does
 * the opposite (it forces right angles on SCREEN) and running it on a projected
 * route would flatten the picture back out, so it is deliberately not used.
 *
 * WHICH FLOOR. A connector is drawn inside the group of the lowest container that
 * holds both of its ends ({@link isoEdgeOwners}), immediately after that
 * container's own floor and before anything standing on it. That ordering is the
 * painter's algorithm doing its job: a box drawn later covers the stretch of
 * connector that passes behind it, which is exactly what a reader expects to see,
 * and a connector between two platforms runs on the floor beneath them and
 * disappears under their slabs rather than flying over them.
 *
 * HEIGHT ALONG THE ROUTE. The two ends rarely stand at the same elevation - a
 * VPC's floor is one level above the region's. The height is therefore
 * interpolated along the route by arc length, so the line climbs steadily instead
 * of jumping at a corner.
 */
import type { SceneGraph } from '../scene.js';
import type { IsoOptions, ScreenPoint } from './project.js';
import { project } from './project.js';

/** Scene-space route points, as a {@link SceneGraph} carries them. */
export type FlatPoints = ReadonlyArray<readonly [number, number]>;

/** Cumulative length at each point of a flat route; the last entry is the total. */
const arcLengths = (points: FlatPoints): readonly number[] => {
  const out: number[] = [0];
  for (let i = 1; i < points.length; i += 1) {
    const [px, py] = points[i - 1] as readonly [number, number];
    const [x, y] = points[i] as readonly [number, number];
    out.push((out[i - 1] ?? 0) + Math.hypot(x - px, y - py));
  }
  return out;
};

/**
 * Projects a routed polyline, lifting it from `zFrom` at its first point to `zTo`
 * at its last.
 *
 * @param points - Route in scene units; never mutated.
 * @param zFrom - Elevation of the floor the route leaves.
 * @param zTo - Elevation of the floor it lands on.
 * @param options - Projection options.
 * @returns The same number of points, in screen units.
 */
export const isoEdgePoints = (points: FlatPoints, zFrom: number, zTo: number, options: IsoOptions): readonly ScreenPoint[] => {
  const lengths = arcLengths(points);
  const total = lengths[lengths.length - 1] ?? 0;
  return points.map((point, i) => {
    const share = total === 0 ? 0 : (lengths[i] ?? 0) / total;
    return project({ x: point[0], y: point[1], z: zFrom + (zTo - zFrom) * share }, options);
  });
};

/** Ancestors of a node, nearest first; a containment cycle is cut at the first repeat. */
const ancestorsOf = (id: string, parentOf: ReadonlyMap<string, string | null>): readonly string[] => {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let cursor = parentOf.get(id) ?? null;
  while (cursor !== null && !seen.has(cursor) && parentOf.has(cursor)) {
    out.push(cursor);
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return out;
};

/**
 * `edge id -> the container whose group the connector is drawn in`, or `''` for
 * the ground layer drawn before every root.
 *
 * An end the scene does not hold, or two ends with no container in common, both
 * land on the ground: a connector is never dropped because its owner could not be
 * worked out.
 */
export const isoEdgeOwners = (scene: SceneGraph): ReadonlyMap<string, string> => {
  const parentOf = new Map<string, string | null>(scene.nodes.map((node) => [node.id, node.parentId]));
  const owners = new Map<string, string>();
  for (const edge of scene.edges) {
    if (!parentOf.has(edge.from) || !parentOf.has(edge.to)) {
      owners.set(edge.id, '');
      continue;
    }
    const target = new Set(ancestorsOf(edge.to, parentOf));
    owners.set(edge.id, ancestorsOf(edge.from, parentOf).find((id) => target.has(id)) ?? '');
  }
  return owners;
};
