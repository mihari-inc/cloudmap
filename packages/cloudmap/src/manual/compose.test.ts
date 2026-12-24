// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { makeRelationship, makeResource } from '../graph/testing.js';
import type { Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import { compose, composedNode } from './compose.js';
import { mintOp, withdrawOp } from './ops.js';
import type { ManualOpPayload } from './ops.js';
import type { ManualOp, ManualOpLog } from './schema.js';

const id = (c: string): string => c.repeat(26);
const VPC = id('a');
const WEB = id('b');
const DRAWN = id('c');
const GHOST = id('d');

const resources: readonly Resource[] = [
  makeResource({ id: VPC, provider: 'aws', type: 'AWS::EC2::VPC', kind: 'network', name: 'prod-vpc' }),
  makeResource({ id: WEB, provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', name: 'web-1', parentId: VPC }),
];
const relationships: readonly Relationship[] = [makeRelationship('routes_to', VPC, WEB)];

let counter = 0;
const op = (payload: ManualOpPayload, over: Partial<{ now: number; opId: string; versionNonce: number }> = {}): ManualOp => {
  counter += 1;
  return mintOp(payload, { actor: 'ana', now: 1_767_225_600_000 + counter, opId: `op-${counter}`, versionNonce: counter, ...over });
};

describe('compose applies manual overrides to observed resources', () => {
  it('passes observations through untouched when the log is empty', () => {
    const view = compose(resources, relationships, []);
    expect(view.nodes.map((node) => [node.id, node.origin, node.label, node.parentId])).toEqual([
      [VPC, 'observed', 'prod-vpc', null],
      [WEB, 'observed', 'web-1', VPC],
    ]);
    expect(view.nodes.every((node) => node.owned.length === 0 && !node.hidden && node.pin === null)).toBe(true);
    expect(view.edges.map((edge) => [edge.key, edge.origin, edge.hidden])).toEqual([[relationshipKey('routes_to', VPC, WEB), 'observed', false]]);
  });

  it('applies every ownable field, and records which fields the operator owns', () => {
    const note = op({ op: 'note.add', field: 'note', nodeId: WEB, noteId: 'n1', body: 'owned by payments' });
    const log: ManualOpLog = [
      op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'payments-api' }),
      op({ op: 'node.hide', field: 'hidden', nodeId: VPC, hidden: true }),
      op({ op: 'pin.set', field: 'pin', nodeId: WEB, pin: { x: 10, y: 20 } }),
      note,
      op({ op: 'cost.assume', field: 'costAssumption', nodeId: WEB, costAssumption: { monthlyEstimate: 90, currency: 'EUR' } }),
    ];
    const view = compose(resources, relationships, log);
    const web = composedNode(view, WEB);
    expect(web?.label).toBe('payments-api');
    expect(web?.pin).toEqual({ x: 10, y: 20 });
    expect(web?.notes).toEqual([{ noteId: 'n1', body: 'owned by payments', actor: 'ana', updated: note.updated }]);
    expect(web?.costAssumption).toEqual({ monthlyEstimate: 90, currency: 'EUR' });
    expect([...(web?.owned ?? [])].sort()).toEqual(['costAssumption', 'label', 'note', 'pin']);
    expect(composedNode(view, VPC)?.hidden).toBe(true);
  });

  it('never writes an assertion back into the observation it decorates', () => {
    const view = compose(resources, relationships, [op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'renamed' })]);
    const web = composedNode(view, WEB);
    expect(web?.label).toBe('renamed');
    expect(web?.resource?.name).toBe('web-1');
    expect(resources[1]?.name).toBe('web-1');
  });

  it('ignores a withdrawn assertion', () => {
    const rename = op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'ghost' });
    const view = compose(resources, relationships, [rename, withdrawOp(rename, { actor: 'ana', now: 1_767_225_700_000, versionNonce: 1 })]);
    expect(composedNode(view, WEB)?.label).toBe('web-1');
    expect(composedNode(view, WEB)?.owned).toEqual([]);
  });
});

describe('compose adds drawn nodes and drawn edges', () => {
  const log: ManualOpLog = [
    op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'planned cache', kind: 'cache', parentId: VPC }),
    op({ op: 'edge.add', relType: 'manual:depends_on', from: WEB, to: DRAWN }),
  ];

  it('adds the drawn node beside the observed ones, with no observation behind it', () => {
    const view = compose(resources, relationships, log);
    const drawn = composedNode(view, DRAWN);
    expect(drawn?.origin).toBe('drawn');
    expect(drawn?.label).toBe('planned cache');
    expect(drawn?.parentId).toBe(VPC);
    expect(drawn?.kind).toBe('cache');
    expect(drawn?.resource).toBeUndefined();
    expect(view.nodes.filter((node) => node.origin === 'observed')).toHaveLength(2);
  });

  it("adds the drawn edge with confidence 'declared' on the same id space as observed edges", () => {
    const view = compose(resources, relationships, log);
    const drawn = view.edges.find((edge) => edge.origin === 'drawn');
    expect(drawn).toEqual({ key: relationshipKey('manual:depends_on', WEB, DRAWN), type: 'manual:depends_on', from: WEB, to: DRAWN, confidence: 'declared', origin: 'drawn', hidden: false });
  });

  it('hides an edge — observed or drawn — without removing it', () => {
    const observedKey = relationshipKey('routes_to', VPC, WEB);
    const view = compose(resources, relationships, [...log, op({ op: 'edge.hide', field: 'hidden', edgeKey: observedKey, hidden: true })]);
    expect(view.edges.find((edge) => edge.key === observedKey)?.hidden).toBe(true);
    expect(view.edges).toHaveLength(2);
  });

  it('drops a drawn edge whose endpoint does not exist, rather than drawing a line to nowhere', () => {
    const view = compose(resources, relationships, [op({ op: 'edge.add', relType: 'manual:depends_on', from: WEB, to: GHOST })]);
    expect(view.edges.filter((edge) => edge.origin === 'drawn')).toEqual([]);
  });

  it('lets the observation win when a drawn node claims an id an agent has since observed', () => {
    const view = compose(resources, relationships, [op({ op: 'node.add', field: 'label', nodeId: WEB, label: 'my guess' })]);
    const web = composedNode(view, WEB);
    expect(web?.origin).toBe('observed');
    expect(web?.label).toBe('web-1');
    expect(view.nodes).toHaveLength(2);
  });
});

describe('reparenting stays a forest', () => {
  it('drops a parent that no node in the view carries', () => {
    const view = compose(resources, relationships, [op({ op: 'node.reparent', field: 'parentId', nodeId: WEB, parentId: GHOST })]);
    expect(composedNode(view, WEB)?.parentId).toBeNull();
  });

  it('cuts a cycle deterministically at its smallest id, the rule graph/containment.ts already applies', () => {
    const view = compose(resources, relationships, [
      op({ op: 'node.reparent', field: 'parentId', nodeId: VPC, parentId: WEB }),
      op({ op: 'node.reparent', field: 'parentId', nodeId: WEB, parentId: VPC }),
    ]);
    expect(composedNode(view, VPC)?.parentId).toBeNull();
    expect(composedNode(view, WEB)?.parentId).toBe(VPC);
  });

  it('refuses to make a node its own parent', () => {
    const view = compose(resources, relationships, [op({ op: 'node.reparent', field: 'parentId', nodeId: WEB, parentId: WEB })]);
    expect(composedNode(view, WEB)?.parentId).toBeNull();
  });
});

describe('compose is pure and its result is not a snapshot', () => {
  it('does not modify the resources, the relationships or the log it is given', () => {
    const log: ManualOpLog = [op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'renamed' }), op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'drawn' })];
    const before = JSON.parse(JSON.stringify({ resources, relationships, log })) as unknown;
    compose(resources, relationships, log);
    compose(resources, relationships, log);
    expect(JSON.parse(JSON.stringify({ resources, relationships, log }))).toEqual(before);
  });

  it('is deterministic: the same inputs compose to the same value', () => {
    const log: ManualOpLog = [op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'drawn' })];
    expect(compose(resources, relationships, log)).toEqual(compose(resources, relationships, [...log].reverse()));
  });

  it('carries none of the fields that would make it look like a Snapshot', () => {
    const view = compose(resources, relationships, []);
    for (const key of ['schema', 'id', 'takenAt', 'kind', 'scopes', 'coverage', 'resources', 'relationships', 'stats']) {
      expect(Object.keys(view)).not.toContain(key);
    }
    expect(Object.keys(view).sort()).toEqual(['edges', 'nodes']);
  });
});

describe('an id is never derived from the label', () => {
  const renames: readonly (readonly [string, string])[] = [
    ['web-1', 'payments-api'],
    ['payments-api', 'payments-api-v2'],
    ['payments-api-v2', 'facturation'],
    ['facturation', 'a'],
    ['a', 'a very long label with spaces, commas and (parentheses)'],
    ['a very long label with spaces, commas and (parentheses)', 'web-1'],
  ];

  it.each(renames)('renaming %s to %s keeps the id, the pin, the notes and the incident edges', (_from, to) => {
    const setup: ManualOpLog = [
      op({ op: 'pin.set', field: 'pin', nodeId: WEB, pin: { x: 42, y: -7 } }),
      op({ op: 'note.add', field: 'note', nodeId: WEB, noteId: 'n1', body: 'incident INC-4' }),
      op({ op: 'note.add', field: 'note', nodeId: WEB, noteId: 'n2', body: 'incident INC-9' }),
      op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'planned cache' }),
      op({ op: 'edge.add', relType: 'manual:depends_on', from: WEB, to: DRAWN }),
    ];
    const before = compose(resources, relationships, setup);
    const after = compose(resources, relationships, [...setup, op({ op: 'node.rename', field: 'label', nodeId: WEB, label: to })]);

    const web = composedNode(after, WEB);
    expect(web?.label).toBe(to);
    expect(web?.id).toBe(WEB);
    expect(web?.id).toBe(composedNode(before, WEB)?.id);
    expect(web?.pin).toEqual({ x: 42, y: -7 });
    expect(web?.notes.map((note) => note.body)).toEqual(['incident INC-4', 'incident INC-9']);
    expect(after.edges.map((edge) => edge.key)).toEqual(before.edges.map((edge) => edge.key));
    expect(after.edges.filter((edge) => edge.from === WEB || edge.to === WEB)).toEqual(before.edges.filter((edge) => edge.from === WEB || edge.to === WEB));
    expect(after.nodes.map((node) => node.id)).toEqual(before.nodes.map((node) => node.id));
  });
});
