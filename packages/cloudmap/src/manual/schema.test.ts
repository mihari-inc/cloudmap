// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { RelationshipSchema, RelTypeSchema, relationshipKey } from '../model/relationship.js';
import {
  MANUAL_FIELDS,
  MANUAL_OPS,
  MANUAL_REL_PREFIX,
  ManualFieldSchema,
  ManualOpSchema,
  isManualRelType,
  manualRelType,
  ownedField,
  parseManualOp,
  safeParseManualOp,
} from './schema.js';

const id = (c: string): string => c.repeat(26);
const NODE = id('a');
const OTHER = id('b');

const envelope = { opId: '01931b4e-0000-7000-8000-000000000001', version: 1, versionNonce: 42, updated: 1_767_225_600_000, isDeleted: false, actor: 'ana' };

const rename = { op: 'node.rename', field: 'label', nodeId: NODE, label: 'payments-api', ...envelope } as const;

describe('the closed field allowlist', () => {
  it('is exactly the six ownable fields', () => {
    expect([...MANUAL_FIELDS]).toEqual(['label', 'parentId', 'hidden', 'pin', 'note', 'costAssumption']);
  });

  it('rejects an op naming a field outside the allowlist — at parse time, in the schema', () => {
    for (const field of ['state', 'tags', 'exposure', 'raw', 'provider', 'id']) {
      expect(() => parseManualOp({ ...rename, field })).toThrow();
      const result = safeParseManualOp({ ...rename, field });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues.some((issue) => issue.path.includes('field'))).toBe(true);
    }
  });

  it('rejects an op that names the wrong allowlisted field for its kind', () => {
    expect(() => parseManualOp({ ...rename, field: 'hidden' })).toThrow();
    expect(() => parseManualOp({ op: 'node.hide', field: 'label', nodeId: NODE, hidden: true, ...envelope })).toThrow();
  });

  it('rejects a structural op that names any field at all — structural ops own none', () => {
    expect(() => parseManualOp({ op: 'edge.add', field: 'label', relType: 'manual:depends_on', from: NODE, to: OTHER, ...envelope })).toThrow();
    expect(() => parseManualOp({ op: 'node.promote', field: 'state', nodeId: NODE, observedId: OTHER, ...envelope })).toThrow();
  });

  it('rejects any unknown key in a payload, so no second field space can appear by accident', () => {
    expect(() => parseManualOp({ ...rename, state: 'stopped' })).toThrow();
    expect(() => parseManualOp({ ...rename, tags: { env: 'prod' } })).toThrow();
  });

  it('accepts every allowlisted field name on its own', () => {
    for (const field of MANUAL_FIELDS) expect(ManualFieldSchema.parse(field)).toBe(field);
    expect(() => ManualFieldSchema.parse('state')).toThrow();
  });
});

describe('ManualOp discriminated union', () => {
  it('names the twelve op kinds', () => {
    expect([...MANUAL_OPS]).toEqual([
      'node.add',
      'node.rename',
      'node.reparent',
      'node.hide',
      'node.promote',
      'edge.add',
      'edge.hide',
      'pin.set',
      'note.add',
      'note.edit',
      'note.remove',
      'cost.assume',
    ]);
  });

  it('parses one well-formed op of every kind, and each owns an allowlisted field or none', () => {
    const ops: readonly unknown[] = [
      { op: 'node.add', field: 'label', nodeId: NODE, label: 'planned cache', kind: 'cache', parentId: null, ...envelope },
      rename,
      { op: 'node.reparent', field: 'parentId', nodeId: NODE, parentId: OTHER, ...envelope },
      { op: 'node.hide', field: 'hidden', nodeId: NODE, hidden: true, ...envelope },
      { op: 'node.promote', nodeId: NODE, observedId: OTHER, ...envelope },
      { op: 'edge.add', relType: 'manual:depends_on', from: NODE, to: OTHER, ...envelope },
      { op: 'edge.hide', field: 'hidden', edgeKey: relationshipKey('depends_on', NODE, OTHER), hidden: true, ...envelope },
      { op: 'pin.set', field: 'pin', nodeId: NODE, pin: { x: 120, y: -40 }, ...envelope },
      { op: 'note.add', field: 'note', nodeId: NODE, noteId: 'n1', body: 'waiting on the network team', ...envelope },
      { op: 'note.edit', field: 'note', nodeId: NODE, noteId: 'n1', body: 'ticket NET-12', ...envelope },
      { op: 'note.remove', field: 'note', nodeId: NODE, noteId: 'n1', ...envelope },
      { op: 'cost.assume', field: 'costAssumption', nodeId: NODE, costAssumption: { monthlyEstimate: 42, currency: 'EUR' }, ...envelope },
    ];
    const parsed = ops.map((op) => parseManualOp(op));
    expect(parsed.map((op) => op.op)).toEqual([...MANUAL_OPS]);
    for (const op of parsed) {
      const field = ownedField(op);
      if (field !== undefined) expect(MANUAL_FIELDS).toContain(field);
    }
    expect(ownedField(parsed[4]!)).toBeUndefined();
    expect(ownedField(parsed[5]!)).toBeUndefined();
  });

  it('requires the whole envelope on every op', () => {
    for (const key of ['opId', 'version', 'versionNonce', 'updated', 'isDeleted', 'actor']) {
      const { [key]: _dropped, ...rest } = rename as Record<string, unknown>;
      expect(() => parseManualOp(rest)).toThrow();
    }
  });

  it('refuses a target that is not a 26-character engine id', () => {
    expect(() => parseManualOp({ ...rename, nodeId: 'not-an-id' })).toThrow();
    expect(() => parseManualOp({ ...rename, nodeId: 'A'.repeat(26) })).toThrow();
  });

  it('refuses a negative version or a nonce outside the 32-bit range', () => {
    expect(() => parseManualOp({ ...rename, version: 0 })).toThrow();
    expect(() => parseManualOp({ ...rename, version: 1.5 })).toThrow();
    expect(() => parseManualOp({ ...rename, versionNonce: -1 })).toThrow();
    expect(() => parseManualOp({ ...rename, versionNonce: 2 ** 32 })).toThrow();
  });

  it('is a discriminated union on `op` — an unknown kind never parses', () => {
    expect(() => parseManualOp({ ...rename, op: 'node.delete' })).toThrow();
    expect(ManualOpSchema.safeParse({ ...rename, op: 'node.delete' }).success).toBe(false);
  });
});

describe('hand-drawn edges need no schema change', () => {
  it('RelTypeSchema is an open union constrained only by a regex, so a manual type parses as-is', () => {
    expect(RelTypeSchema.parse('manual:depends_on')).toBe('manual:depends_on');
    expect(() => RelTypeSchema.parse('manual|depends_on')).toThrow();
    expect(() => RelTypeSchema.parse('')).toThrow();
  });

  it("a hand-drawn relationship parses with confidence 'declared'", () => {
    const drawn = {
      key: relationshipKey('manual:depends_on', NODE, OTHER),
      type: 'manual:depends_on',
      from: NODE,
      to: OTHER,
      confidence: 'declared',
      source: 'manual',
    };
    expect(RelationshipSchema.parse(drawn)).toEqual(drawn);
  });

  it('marks a manual relationship type by its prefix', () => {
    expect(MANUAL_REL_PREFIX).toBe('manual:');
    expect(manualRelType('depends_on')).toBe('manual:depends_on');
    expect(isManualRelType('manual:depends_on')).toBe(true);
    expect(isManualRelType('depends_on')).toBe(false);
  });
});
