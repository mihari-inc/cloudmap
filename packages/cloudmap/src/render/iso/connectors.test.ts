// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { SceneEdge, SceneGraph, SceneNode } from '../scene.js';
import { isoEdgePoints, isoEdgeOwners } from './connectors.js';
import { isoElevation } from './planes.js';
import { project } from './project.js';

const node = (id: string, parentId: string | null, depth: number): SceneNode => ({
  id,
  kind: 'instance',
  rect: { x: depth * 4, y: depth * 4, w: 2, h: 2 },
  depth,
  parentId,
  icon: 'lu:box',
  label: id,
  badges: [],
});

const edge = (id: string, from: string, to: string): SceneEdge => ({ id, from, to, kind: 'routes_to', points: [[0, 0], [4, 4]], confidence: 'inferred' });

const scene = (nodes: readonly SceneNode[], edges: readonly SceneEdge[]): SceneGraph => ({
  nodes,
  edges,
  bands: [],
  bounds: { x: 0, y: 0, w: 10, h: 10 },
  projection: 'iso',
});

describe('isoEdgePoints', () => {
  it('projects every point of the route instead of drawing the flat one', () => {
    const points = isoEdgePoints([[0, 0], [4, 0], [4, 4]], 0, 0, { tile: 10 });
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual(project({ x: 0, y: 0, z: 0 }, { tile: 10 }));
    expect(points[2]).toEqual(project({ x: 4, y: 4, z: 0 }, { tile: 10 }));
    // A run along X alone is no longer horizontal on screen: that IS the projection.
    expect((points[1] ?? [0, 0])[1]).not.toBe((points[0] ?? [0, 0])[1]);
  });

  it('climbs from the floor it leaves to the floor it lands on, in step with the route', () => {
    const flat = isoEdgePoints([[0, 0], [10, 0]], 0, 0, { tile: 1 });
    const climbing = isoEdgePoints([[0, 0], [10, 0]], 0, 40, { tile: 1 });
    expect((climbing[0] ?? [0, 0])[1]).toBe((flat[0] ?? [0, 0])[1]);
    // The far end sits higher on screen by the whole elevation difference.
    expect((climbing[1] ?? [0, 0])[1]).toBeLessThan((flat[1] ?? [0, 0])[1]);
  });

  it('keeps a single point drawable rather than returning an empty path', () => {
    expect(isoEdgePoints([[2, 3]], 0, 0, {})).toHaveLength(1);
    expect(isoEdgePoints([], 0, 0, {})).toEqual([]);
  });
});

describe('isoEdgeOwners', () => {
  const graph = scene(
    [
      node('region', null, 0),
      node('vpc-a', 'region', 1),
      node('vpc-b', 'region', 1),
      node('web', 'vpc-a', 2),
      node('api', 'vpc-a', 2),
      node('db', 'vpc-b', 2),
      node('orphan', null, 0),
    ],
    [edge('same', 'web', 'api'), edge('across', 'web', 'db'), edge('root', 'region', 'orphan'), edge('missing', 'web', 'gone')],
  );
  const owners = isoEdgeOwners(graph);

  it('gives an edge to the floor both of its ends stand on', () => {
    expect(owners.get('same')).toBe('vpc-a');
  });

  it('gives a crossing edge to the lowest container that holds both ends', () => {
    // It runs on the region floor and disappears under the VPC slabs it crosses,
    // which is exactly where a connector between two platforms belongs.
    expect(owners.get('across')).toBe('region');
  });

  it('puts an edge with no common container on the ground layer', () => {
    expect(owners.get('root')).toBe('');
    expect(owners.get('missing')).toBe('');
  });
});
