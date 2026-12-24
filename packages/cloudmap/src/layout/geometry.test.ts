// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildElkGraph } from './elk-graph.js';
import { flattenElk, toElkTree } from './geometry.js';
import { buildPlan } from './group.js';
import { createInProcessRunner } from './runner-node.js';
import { buildEstate, edge } from './testing.js';

const estate = buildEstate([
  { id: 'vpc', kind: 'network' },
  { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
  { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
  { id: 'web', kind: 'instance', parent: 'sub-a' },
  { id: 'api', kind: 'instance', parent: 'sub-a' },
  { id: 'db', kind: 'database', parent: 'sub-b' },
]);
const plan = buildPlan({ resources: estate, relationships: [edge('web', 'api'), edge('api', 'db')] });

describe('toElkTree', () => {
  it('is the exact inverse of flattenElk on the graph ELK produced', async () => {
    const laid = await createInProcessRunner().run(buildElkGraph(plan, { seed: 1 }).graph);
    const geometry = flattenElk(laid);
    // What the pin pass relies on: rebuilding the tree and flattening it again is a
    // no-op, so a run whose pins change nothing is identical down to the coordinate.
    const round = flattenElk(toElkTree(plan, geometry));
    expect([...round.rects.entries()].sort()).toEqual([...geometry.rects.entries()].sort());
    expect([...round.routes.entries()].sort()).toEqual([...geometry.routes.entries()].sort());
  });

  it('nests the tree the plan describes, parent-relative', async () => {
    const laid = await createInProcessRunner().run(buildElkGraph(plan, { seed: 1 }).graph);
    const geometry = flattenElk(laid);
    const tree = toElkTree(plan, geometry);
    const vpc = tree.children?.find((n) => n.id === 'vpc');
    const subA = vpc?.children?.find((n) => n.id === 'sub-a');
    const web = subA?.children?.find((n) => n.id === 'web');
    expect(tree.children?.map((n) => n.id)).toEqual(['vpc']);
    expect(subA?.children?.map((n) => n.id)).toEqual(['web', 'api']);
    const absoluteWeb = geometry.rects.get('web');
    const absoluteSubA = geometry.rects.get('sub-a');
    expect(web?.x).toBeCloseTo((absoluteWeb?.x ?? 0) - (absoluteSubA?.x ?? 0), 6);
  });

  it('drops a node the run did not place, and its subtree with it', () => {
    const geometry = { rects: new Map([['vpc', { x: 0, y: 0, w: 200, h: 200 }]]), routes: new Map() };
    // The rule `build-scene.ts` draws by: no rect, no box - and no children either,
    // because a child's coordinates mean nothing without the parent they are relative to.
    const tree = toElkTree(plan, geometry);
    expect(tree.children?.map((n) => n.id)).toEqual(['vpc']);
    expect(tree.children?.[0]?.children).toBeUndefined();
  });

  it('declares every routed edge on the root, and leaves the unrouted ones out', async () => {
    const laid = await createInProcessRunner().run(buildElkGraph(plan, { seed: 1 }).graph);
    const geometry = flattenElk(laid);
    const partial = { rects: geometry.rects, routes: new Map([...geometry.routes].slice(0, 1)) };
    const tree = toElkTree(plan, partial);
    expect(tree.edges).toHaveLength(1);
    expect(tree.edges?.[0]?.sections).toHaveLength(1);
  });
});
