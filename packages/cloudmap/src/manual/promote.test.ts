// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { makeResource } from '../graph/testing.js';
import type { Resource } from '../model/resource.js';
import { compose, composedNode } from './compose.js';
import { mintOp } from './ops.js';
import type { ManualOpPayload } from './ops.js';
import { applyPromotions, planPromotions, promote } from './promote.js';
import { effectiveOps } from './reconcile.js';
import type { ManualOp, ManualOpLog } from './schema.js';

const id = (c: string): string => c.repeat(26);
const DRAWN = id('a');
const OBSERVED = id('b');
const NEIGHBOUR = id('c');

let counter = 0;
const op = (payload: ManualOpPayload): ManualOp => {
  counter += 1;
  return mintOp(payload, { actor: 'ana', now: 1_767_225_600_000 + counter, opId: `op-${counter}`, versionNonce: counter });
};

const mint = (index: number): { opId: string; versionNonce: number } => ({ opId: `promoted-${index}`, versionNonce: 1_000 + index });
const options = { actor: 'agent', now: 1_767_226_000_000, mint };

const observed: readonly Resource[] = [
  makeResource({ id: OBSERVED, provider: 'aws', type: 'AWS::ElastiCache::CacheCluster', kind: 'cache', name: 'sessions-cache' }),
  makeResource({ id: NEIGHBOUR, provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', name: 'web-1' }),
];

const drawnLog = (): ManualOpLog => [
  op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'planned cache', kind: 'cache', parentId: null }),
  op({ op: 'pin.set', field: 'pin', nodeId: DRAWN, pin: { x: 12, y: 34 } }),
  op({ op: 'note.add', field: 'note', nodeId: DRAWN, noteId: 'n1', body: 'ordered, waiting for capacity' }),
  op({ op: 'cost.assume', field: 'costAssumption', nodeId: DRAWN, costAssumption: { monthlyEstimate: 30, currency: 'EUR' } }),
  op({ op: 'edge.add', relType: 'manual:depends_on', from: NEIGHBOUR, to: DRAWN }),
  op({ op: 'node.promote', nodeId: DRAWN, observedId: OBSERVED }),
];

describe('planPromotions', () => {
  it('plans nothing until an agent actually observes the resource', () => {
    expect(planPromotions(drawnLog(), [], options)).toEqual([]);
    expect(planPromotions(drawnLog(), [NEIGHBOUR], options)).toEqual([]);
  });

  it('plans a promotion once the observed id is present', () => {
    const [plan, ...rest] = planPromotions(drawnLog(), [OBSERVED, NEIGHBOUR], options);
    expect(rest).toEqual([]);
    expect(plan?.drawnId).toBe(DRAWN);
    expect(plan?.observedId).toBe(OBSERVED);
  });

  it('carries every decoration of the drawn node onto the observed id, as fresh assertions', () => {
    const [plan] = planPromotions(drawnLog(), [OBSERVED], options);
    const carried = plan?.carried ?? [];
    expect(carried.map((entry) => entry.op).sort()).toEqual(['cost.assume', 'edge.add', 'note.add', 'pin.set']);
    for (const entry of carried) {
      expect(entry.version).toBe(1);
      expect(entry.isDeleted).toBe(false);
      expect(entry.actor).toBe('agent');
      expect(entry.updated).toBe(1_767_226_000_000);
    }
    expect(carried.find((entry) => entry.op === 'pin.set' && entry.nodeId === OBSERVED)).toBeDefined();
    expect(carried.find((entry) => entry.op === 'edge.add' && entry.to === OBSERVED && entry.from === NEIGHBOUR)).toBeDefined();
    expect(carried.some((entry) => JSON.stringify(entry).includes(DRAWN))).toBe(false);
  });

  it('does not carry the drawn label onto the observation — the observed name wins', () => {
    const [plan] = planPromotions(drawnLog(), [OBSERVED], options);
    expect(plan?.carried.some((entry) => entry.op === 'node.rename' || entry.op === 'node.add')).toBe(false);
  });

  it('retires the drawn node, its decorations and the promotion itself, as tombstones', () => {
    const [plan] = planPromotions(drawnLog(), [OBSERVED], options);
    const retired = plan?.retired ?? [];
    expect(retired.every((entry) => entry.isDeleted)).toBe(true);
    expect(retired.map((entry) => entry.op).sort()).toEqual(['cost.assume', 'edge.add', 'node.add', 'node.promote', 'note.add', 'pin.set']);
    expect(retired.every((entry) => entry.version === 2)).toBe(true);
  });

  it('never clobbers an assertion the operator already made on the observed node', () => {
    const existing = op({ op: 'pin.set', field: 'pin', nodeId: OBSERVED, pin: { x: 999, y: 999 } });
    const [plan] = planPromotions([...drawnLog(), existing], [OBSERVED], options);
    expect(plan?.carried.some((entry) => entry.op === 'pin.set')).toBe(false);
    expect(plan?.carried.map((entry) => entry.op).sort()).toEqual(['cost.assume', 'edge.add', 'note.add']);
  });
});

describe('applyPromotions', () => {
  it('appends to the log and never rewrites or removes a row', () => {
    const log = drawnLog();
    const next = applyPromotions(log, planPromotions(log, [OBSERVED], options));
    expect(next.slice(0, log.length)).toEqual(log);
    expect(next.length).toBeGreaterThan(log.length);
  });

  it('moves the pin, the note and the cost assumption onto the observed node', () => {
    const next = promote(drawnLog(), [OBSERVED], options);
    const view = compose(observed, [], next);
    const cache = composedNode(view, OBSERVED);
    expect(cache?.origin).toBe('observed');
    expect(cache?.label).toBe('sessions-cache');
    expect(cache?.pin).toEqual({ x: 12, y: 34 });
    expect(cache?.notes.map((note) => note.body)).toEqual(['ordered, waiting for capacity']);
    expect(cache?.costAssumption).toEqual({ monthlyEstimate: 30, currency: 'EUR' });
    expect(composedNode(view, DRAWN)).toBeUndefined();
  });

  it('keeps the incident edge, now landing on the observed id', () => {
    const view = compose(observed, [], promote(drawnLog(), [OBSERVED], options));
    expect(view.edges.map((edge) => [edge.from, edge.to, edge.origin])).toEqual([[NEIGHBOUR, OBSERVED, 'drawn']]);
  });

  it('is idempotent: promoting again plans nothing and changes nothing', () => {
    const once = promote(drawnLog(), [OBSERVED], options);
    expect(planPromotions(once, [OBSERVED], options)).toEqual([]);
    expect(promote(once, [OBSERVED], options)).toEqual(once);
    expect(effectiveOps(promote(once, [OBSERVED], options))).toEqual(effectiveOps(once));
  });

  it('does not modify the log it is given', () => {
    const log = drawnLog();
    const frozen = JSON.parse(JSON.stringify(log)) as unknown;
    promote(log, [OBSERVED], options);
    expect(JSON.parse(JSON.stringify(log))).toEqual(frozen);
  });

  it('leaves the observation itself untouched — a promotion is still only an assertion', () => {
    const frozen = JSON.parse(JSON.stringify(observed)) as unknown;
    compose(observed, [], promote(drawnLog(), [OBSERVED], options));
    expect(JSON.parse(JSON.stringify(observed))).toEqual(frozen);
  });
});
