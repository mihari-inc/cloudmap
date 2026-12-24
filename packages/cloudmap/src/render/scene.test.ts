// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { SceneGraph, SceneNode } from './scene.js';
import { childrenOf, emptyScene, isDrawnNode, resourceIdOf, sceneBounds, sceneBoundsOf, sceneNodeById, unionRect } from './scene.js';

const node = (id: string, x: number, y: number, parentId: string | null = null, instanceOf?: string): SceneNode => ({
  id,
  kind: 'instance',
  rect: { x, y, w: 10, h: 10 },
  depth: parentId === null ? 0 : 1,
  parentId,
  icon: 'lu:box',
  label: id,
  badges: [],
  ...(instanceOf === undefined ? {} : { instanceOf }),
});

describe('scene helpers', () => {
  it('emptyScene has no nodes, zero bounds and the requested projection', () => {
    expect(emptyScene()).toEqual({ nodes: [], edges: [], bands: [], bounds: { x: 0, y: 0, w: 0, h: 0 }, projection: '2d' });
    expect(emptyScene('iso').projection).toBe('iso');
  });

  it('unionRect and sceneBounds compute the enclosing rectangle', () => {
    expect(unionRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 20, w: 10, h: 10 })).toEqual({ x: 0, y: 0, w: 15, h: 30 });
    expect(sceneBounds([node('a', 0, 0), node('b', 30, -5)])).toEqual({ x: 0, y: -5, w: 40, h: 15 });
    expect(sceneBounds([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('resourceIdOf resolves multi-membership instances to their resource', () => {
    expect(resourceIdOf(node('r1', 0, 0))).toBe('r1');
    expect(resourceIdOf(node('r1@sg-1', 0, 0, null, 'r1'))).toBe('r1');
  });

  it('indexes nodes by id and by parent without mutating the scene', () => {
    const nodes = [node('vpc', 0, 0), node('a', 1, 1, 'vpc'), node('b', 2, 2, 'vpc')];
    const scene: SceneGraph = { ...emptyScene(), nodes, bounds: sceneBounds(nodes) };
    expect(sceneNodeById(scene).get('a')?.label).toBe('a');
    expect(childrenOf(scene, 'vpc').map((n) => n.id)).toEqual(['a', 'b']);
    expect(childrenOf(scene, null).map((n) => n.id)).toEqual(['vpc']);
    expect(scene.nodes).toBe(nodes);
  });
});

describe('sceneBoundsOf', () => {
  it('covers the bands and the routed edge points as well as the node rects', () => {
    const nodes = [node('a', 0, 0), node('b', 30, 0)];
    const scene: SceneGraph = {
      ...emptyScene(),
      nodes,
      bands: [{ containerId: 'a', zone: 'z', rect: { x: -20, y: -4, w: 10, h: 10 } }],
      edges: [{ id: 'e', from: 'a', to: 'b', kind: 'routes_to', points: [[5, 5], [200, 5], [200, 90]], confidence: 'declared' }],
      bounds: sceneBounds(nodes),
    };
    expect(sceneBoundsOf(scene)).toEqual({ x: -20, y: -4, w: 220, h: 94 });
    expect(sceneBoundsOf({ ...emptyScene() })).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(scene.nodes).toBe(nodes);
  });
});

describe('isDrawnNode', () => {
  it('is true only for a node a human asserted, never by inference from the id or the kind', () => {
    const base: SceneNode = { id: 'a', kind: 'instance', rect: { x: 0, y: 0, w: 10, h: 10 }, depth: 0, parentId: null, icon: 'lu:box', label: 'a', badges: [] };
    expect(isDrawnNode(base)).toBe(false);
    expect(isDrawnNode({ ...base, origin: 'observed' })).toBe(false);
    expect(isDrawnNode({ ...base, origin: 'drawn' })).toBe(true);
    expect(isDrawnNode({ ...base, id: 'manual:1', kind: 'manual' })).toBe(false);
  });
});
