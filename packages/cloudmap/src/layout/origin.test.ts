// SPDX-License-Identifier: MIT

/**
 * ADR-15's boundary carried through the layout pipeline.
 *
 * ONE rule, two enforcement points: `provenance.source === 'manual'` is what
 * `../protocol/ingest-guard.ts` refuses on the wire (`MANUAL_SOURCE_NOT_INGESTABLE`)
 * and what marks a box as a drawing on the canvas. These tests pin the second half:
 * `buildPlan` derives `PlanNode.origin` from the provenance, `summarisePlan` never
 * hides a drawing inside an anonymous count, and `buildScene` carries the mark onto
 * `SceneNode.origin`, which is the only thing the renderers branch on.
 */
import { describe, expect, it } from 'vitest';

import { makeResource } from '../graph/testing.js';
import type { Resource } from '../model/resource.js';
import type { Rect } from '../render/scene.js';
import { isDrawnNode } from '../render/scene.js';
import { buildScene } from './build-scene.js';
import type { Geometry } from './geometry.js';
import { buildPlan } from './group.js';
import { summarisePlan } from './summarise.js';
import type { LayoutPlan } from './types.js';

const id = (letter: string, index = 0): string => `${letter.repeat(25)}${'abcdefghijklmnopqrstuvwxyz'[index] ?? 'z'}`;

const VPC = id('a');
const OBSERVED = id('b');
const DRAWN = id('c');

const observed = (resourceId: string, name: string, parentId: string | null = null, kind = 'instance'): Resource =>
  makeResource({ id: resourceId, provider: 'aws', type: 'AWS::EC2::Instance', kind, name, parentId, scope: { provider: 'aws', account: 'acct' } });

/** The same row an operator's assertion produces: an engine-shaped id and `source: 'manual'`. */
const drawn = (resourceId: string, name: string, parentId: string | null = null, kind = 'instance'): Resource => ({
  ...observed(resourceId, name, parentId, kind),
  provenance: { source: 'manual', observedAt: '2026-09-01T08:00:00.000Z' },
});

const flatGeometry = (plan: LayoutPlan): Geometry => {
  const rect: Rect = { x: 0, y: 0, w: 120, h: 60 };
  return { rects: new Map(plan.nodes.map((node) => [node.id, rect])), routes: new Map() };
};

const originsOf = (plan: LayoutPlan): ReadonlyMap<string, string | undefined> => new Map(plan.nodes.map((node) => [node.id, node.origin]));

describe('buildPlan derives the origin of a node from its provenance', () => {
  it('marks a `manual` resource drawn and leaves every observation unmarked', () => {
    const plan = buildPlan({ resources: [observed(VPC, 'prod-vpc', null, 'network'), observed(OBSERVED, 'web-1', VPC), drawn(DRAWN, 'planned cache', VPC)] });
    const origins = originsOf(plan);
    expect(origins.get(DRAWN)).toBe('drawn');
    // Absence IS the observed case — the scene contract, and what keeps an
    // observation-only document byte-identical to what it rendered before.
    expect(origins.get(OBSERVED)).toBeUndefined();
    expect(origins.get(VPC)).toBeUndefined();
  });

  it('leaves a virtual group container unmarked even when every child is drawn', () => {
    const resources = [drawn(DRAWN, 'planned cache', null), drawn(id('d'), 'planned queue', null)];
    const plan = buildPlan({ resources, view: { name: 'drawn-only', filter: '', groupBy: ['account'], projection: '2d', excludedKinds: [] } });
    const groups = plan.nodes.filter((node) => node.virtual);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.every((node) => node.origin === undefined)).toBe(true);
  });
});

describe('summarisePlan never collapses a drawing into a count', () => {
  const manyObserved = Array.from({ length: 6 }, (_, index) => observed(id('e', index), `web-${String(index)}`, VPC));

  it('keeps drawn leaves out of the collapsed group and off the summary node', () => {
    const resources = [observed(VPC, 'prod-vpc', null, 'network'), ...manyObserved, drawn(DRAWN, 'planned cache', VPC)];
    const summarised = summarisePlan(buildPlan({ resources }), { threshold: 3 });
    const ids = summarised.nodes.map((node) => node.id);
    expect(ids).toContain(DRAWN);
    const summary = summarised.nodes.filter((node) => node.summary !== undefined);
    expect(summary).toHaveLength(1);
    expect(summary[0]?.summary?.count).toBe(manyObserved.length);
    expect(summary[0]?.origin).toBeUndefined();
  });
});

describe('buildScene carries the origin onto the scene node', () => {
  it('propagates `drawn` and emits nothing for an observation', () => {
    const plan = buildPlan({ resources: [observed(VPC, 'prod-vpc', null, 'network'), observed(OBSERVED, 'web-1', VPC), drawn(DRAWN, 'planned cache', VPC)] });
    const { scene } = buildScene(plan, flatGeometry(plan));
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    const drawnNode = byId.get(DRAWN);
    const observedNode = byId.get(OBSERVED);
    expect(drawnNode).toBeDefined();
    expect(observedNode).toBeDefined();
    expect(drawnNode !== undefined && isDrawnNode(drawnNode)).toBe(true);
    expect(observedNode?.origin).toBeUndefined();
    expect(scene.nodes.filter(isDrawnNode).map((node) => node.id)).toEqual([DRAWN]);
  });
});
