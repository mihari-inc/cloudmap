// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildPlan } from './group.js';
import { SUMMARY_THRESHOLD, VISIBLE_NODE_CAP, summarisePlan, summaryNodeId } from './summarise.js';
import { buildEstate, edge } from './testing.js';

const leaf = (i: number, kind: string, parent: string) => ({
  id: `${kind}-${String(i).padStart(3, '0')}`,
  kind,
  parent,
});

const estate = (counts: Readonly<Record<string, number>>) =>
  buildEstate([
    { id: 'vpc', kind: 'network' },
    { id: 'sub', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
    ...Object.entries(counts).flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => leaf(i, kind, 'sub'))),
  ]);

const planOf = (counts: Readonly<Record<string, number>>) => buildPlan({ resources: estate(counts) });

describe('constants', () => {
  it('are the documented, measured figures', () => {
    expect(SUMMARY_THRESHOLD).toBe(40);
    expect(VISIBLE_NODE_CAP).toBe(1500);
  });
});

describe('summarisePlan', () => {
  it('keeps every leaf at the threshold', () => {
    const out = summarisePlan(planOf({ instance: SUMMARY_THRESHOLD }));
    expect(out.nodes.filter((n) => n.kind === 'instance')).toHaveLength(SUMMARY_THRESHOLD);
    expect(out.summaryNodes).toBe(0);
    expect(out.hiddenNodes).toBe(0);
  });

  it('collapses more than the threshold into one typed node carrying the count', () => {
    const out = summarisePlan(planOf({ instance: 45 }));
    const summaries = out.nodes.filter((n) => n.summary !== undefined);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.summary).toEqual({ of: 'instance', count: 45 });
    expect(summaries[0]?.id).toBe(summaryNodeId('sub', 'instance'));
    expect(summaries[0]?.parentId).toBe('sub');
    expect(out.nodes.some((n) => n.id === 'instance-000')).toBe(false);
    expect(out.summaryNodes).toBe(1);
    expect(out.hiddenNodes).toBe(45);
  });

  it('collapses each kind separately and leaves the other kinds alone', () => {
    const out = summarisePlan(planOf({ instance: 41, database: 3 }));
    expect(out.nodes.filter((n) => n.summary !== undefined)).toHaveLength(1);
    expect(out.nodes.filter((n) => n.kind === 'database' && n.summary === undefined)).toHaveLength(3);
  });

  it('never collapses a container', () => {
    const many = buildEstate([
      { id: 'vpc', kind: 'network' },
      ...Array.from({ length: 45 }, (_, i) => ({ id: `s${String(i).padStart(3, '0')}`, kind: 'subnet', parent: 'vpc' })),
      ...Array.from({ length: 45 }, (_, i) => ({ id: `i${String(i).padStart(3, '0')}`, kind: 'instance', parent: `s${String(i).padStart(3, '0')}` })),
    ]);
    const out = summarisePlan(buildPlan({ resources: many }));
    expect(out.nodes.filter((n) => n.kind === 'subnet')).toHaveLength(45);
  });

  it('re-points an edge of a collapsed leaf onto its summary node', () => {
    const resources = estate({ instance: 45 });
    const plan = buildPlan({ resources, relationships: [edge('vpc', 'instance-000')] });
    const out = summarisePlan(plan);
    expect(out.edges).toHaveLength(1);
    expect(out.edges[0]?.to).toBe(summaryNodeId('sub', 'instance'));
  });

  it('is deterministic: the same plan gives the same nodes in the same order', () => {
    expect(summarisePlan(planOf({ instance: 45 }))).toEqual(summarisePlan(planOf({ instance: 45 })));
  });

  it('enforces the global visible-node cap by collapsing the biggest groups first', () => {
    const out = summarisePlan(planOf({ instance: 30, database: 20 }), { threshold: 1000, cap: 40 });
    expect(out.nodes.length).toBeLessThanOrEqual(40);
    expect(out.nodes.some((n) => n.summary?.of === 'instance')).toBe(true);
    expect(out.nodes.filter((n) => n.kind === 'database' && n.summary === undefined)).toHaveLength(20);
  });
});
