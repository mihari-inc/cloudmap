// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { flattenElk, offsetGeometry, toPositionMap } from './geometry.js';
import { buildPlan } from './group.js';
import { chooseStrategy, runPerContainerPasses, runSinglePass } from './passes.js';
import { createInProcessRunner } from './runner-node.js';
import { VISIBLE_NODE_CAP } from './summarise.js';
import { buildEstate, edge } from './testing.js';
import type { ElkNode } from './types.js';

describe('chooseStrategy', () => {
  it('keeps the single pass at or below the cap', () => {
    expect(chooseStrategy(VISIBLE_NODE_CAP)).toBe('single');
    expect(chooseStrategy(10)).toBe('single');
  });

  it('switches to per-container passes above the cap', () => {
    expect(chooseStrategy(VISIBLE_NODE_CAP + 1)).toBe('per-container');
    expect(chooseStrategy(7, 'auto', 6)).toBe('per-container');
  });

  it('obeys an explicit strategy', () => {
    expect(chooseStrategy(1, 'per-container')).toBe('per-container');
    expect(chooseStrategy(10_000, 'single')).toBe('single');
  });
});

const estate = buildEstate([
  { id: 'vpc', kind: 'network' },
  { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
  { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
  { id: 'web', kind: 'instance', parent: 'sub-a' },
  { id: 'api', kind: 'instance', parent: 'sub-a' },
  { id: 'db', kind: 'database', parent: 'sub-b' },
]);
const plan = buildPlan({ resources: estate, relationships: [edge('web', 'api'), edge('api', 'db')] });

describe('passes', () => {
  it('the single pass places every node and routes every edge', async () => {
    const geometry = await runSinglePass(createInProcessRunner(), plan, { seed: 1 });
    expect([...geometry.rects.keys()].sort()).toEqual([...plan.nodes.map((n) => n.id)].sort());
    expect(geometry.routes.size).toBe(plan.edges.length);
    expect(geometry.rects.get('web')?.w).toBeGreaterThan(0);
  });

  it('the per-container passes place every node but only route the local edges', async () => {
    const geometry = await runPerContainerPasses(createInProcessRunner(), plan, { seed: 1 });
    expect([...geometry.rects.keys()].sort()).toEqual([...plan.nodes.map((n) => n.id)].sort());
    // web -> api share a subnet and are routed; api -> db crosses one and is not.
    expect(geometry.routes.size).toBe(1);
  });

  it('keeps children inside their container in both strategies', async () => {
    for (const geometry of [
      await runSinglePass(createInProcessRunner(), plan, { seed: 1 }),
      await runPerContainerPasses(createInProcessRunner(), plan, { seed: 1 }),
    ]) {
      const parent = geometry.rects.get('sub-a');
      const child = geometry.rects.get('web');
      expect(child?.x).toBeGreaterThanOrEqual(parent?.x ?? 0);
      expect((child?.x ?? 0) + (child?.w ?? 0)).toBeLessThanOrEqual((parent?.x ?? 0) + (parent?.w ?? 0));
    }
  });
});

const laid: ElkNode = {
  id: 'root',
  x: 0,
  y: 0,
  children: [
    {
      id: 'box',
      x: 10,
      y: 20,
      width: 200,
      height: 100,
      children: [{ id: 'leaf', x: 5, y: 5, width: 50, height: 20 }],
      edges: [{ id: 'e', sources: ['leaf'], targets: ['leaf'], sections: [{ startPoint: { x: 1, y: 2 }, endPoint: { x: 3, y: 4 } }] }],
    },
  ],
};

describe('geometry', () => {
  it('flattens ELK output to absolute coordinates', () => {
    const geometry = flattenElk(laid);
    expect(geometry.rects.get('box')).toEqual({ x: 10, y: 20, w: 200, h: 100 });
    expect(geometry.rects.get('leaf')).toEqual({ x: 15, y: 25, w: 50, h: 20 });
    expect(geometry.routes.get('e')).toEqual([
      [11, 22],
      [13, 24],
    ]);
  });

  it('offsets a whole geometry without touching the input', () => {
    const geometry = flattenElk(laid);
    const moved = offsetGeometry(geometry, 100, 1000);
    expect(moved.rects.get('leaf')).toEqual({ x: 115, y: 1025, w: 50, h: 20 });
    expect(geometry.rects.get('leaf')).toEqual({ x: 15, y: 25, w: 50, h: 20 });
  });

  it('converts absolute rects to parent-relative positions', () => {
    const positions = toPositionMap(
      flattenElk(laid).rects,
      new Map([
        ['box', null],
        ['leaf', 'box'],
      ]),
    );
    expect(positions['box']).toEqual({ x: 10, y: 20, width: 200, height: 100 });
    expect(positions['leaf']).toEqual({ x: 5, y: 5, width: 50, height: 20 });
  });
});
