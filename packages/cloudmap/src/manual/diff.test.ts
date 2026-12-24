// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { diffSnapshots } from '../graph/diff.js';
import { makeSnapshot } from '../graph/testing.js';
import { MANUAL_INTENT_KEYS, MANUAL_DIFF_KEYS, diffManual, manualIntents } from './diff.js';
import { mintOp, reviseOp, withdrawOp } from './ops.js';
import type { ManualOpPayload } from './ops.js';
import type { ManualOp, ManualOpLog } from './schema.js';

const id = (c: string): string => c.repeat(26);
const WEB = id('a');
const DRAWN = id('b');

let counter = 0;
const op = (payload: ManualOpPayload): ManualOp => {
  counter += 1;
  return mintOp(payload, { actor: 'ana', now: 1_767_225_600_000 + counter, opId: `op-${counter}`, versionNonce: counter });
};
const later = { actor: 'bo', now: 1_767_225_900_000, versionNonce: 900 };

describe('diffManual diffs intents, not observations', () => {
  it('reports a newly asserted intent', () => {
    const rename = op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'payments-api' });
    const diff = diffManual([], [rename]);
    expect(diff.withdrawn).toEqual([]);
    expect(diff.revised).toEqual([]);
    expect(diff.asserted).toHaveLength(1);
    expect(diff.asserted[0]).toMatchObject({ intent: 'node.rename', target: WEB, field: 'label', actor: 'ana', assertion: 'payments-api' });
  });

  it('reports a revision of an intent that already existed', () => {
    const first = op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'old' });
    const second = reviseOp(first, { label: 'new' }, later);
    const diff = diffManual([first], [first, second]);
    expect(diff.asserted).toEqual([]);
    expect(diff.withdrawn).toEqual([]);
    expect(diff.revised.map((row) => [row.intent, row.assertion, row.actor])).toEqual([['node.rename', 'new', 'bo']]);
  });

  it('reports a withdrawal when the newest row on a slot is a tombstone', () => {
    const pin = op({ op: 'pin.set', field: 'pin', nodeId: WEB, pin: { x: 1, y: 2 } });
    const diff = diffManual([pin], [pin, withdrawOp(pin, later)]);
    expect(diff.asserted).toEqual([]);
    expect(diff.revised).toEqual([]);
    expect(diff.withdrawn.map((row) => [row.intent, row.field, row.target])).toEqual([['pin.set', 'pin', WEB]]);
  });

  it('says nothing when the two logs reconcile to the same intents, whatever their order', () => {
    const log: ManualOpLog = [op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'planned' }), op({ op: 'node.hide', field: 'hidden', nodeId: WEB, hidden: true })];
    expect(diffManual(log, [...log].reverse())).toEqual({ asserted: [], revised: [], withdrawn: [] });
    expect(diffManual(log, log)).toEqual({ asserted: [], revised: [], withdrawn: [] });
  });

  it('describes a structural assertion by its endpoints, not by a field', () => {
    const edge = op({ op: 'edge.add', relType: 'manual:depends_on', from: WEB, to: DRAWN });
    const [row] = diffManual([], [edge]).asserted;
    expect(row?.field).toBeNull();
    expect(row?.target).toBe(`manual:depends_on|${WEB}|${DRAWN}`);
  });

  it('lists intents of a single log, sorted by slot and deterministic', () => {
    const log: ManualOpLog = [op({ op: 'node.hide', field: 'hidden', nodeId: WEB, hidden: true }), op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'x' })];
    const intents = manualIntents(log);
    expect(intents.map((row) => row.slot)).toEqual([...intents.map((row) => row.slot)].sort());
    expect(manualIntents([...log].reverse())).toEqual(intents);
  });

  it('does not modify either log', () => {
    const before: ManualOpLog = [op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'a' })];
    const after: ManualOpLog = [...before, op({ op: 'node.hide', field: 'hidden', nodeId: WEB, hidden: true })];
    const frozen = JSON.parse(JSON.stringify({ before, after })) as unknown;
    diffManual(before, after);
    expect(JSON.parse(JSON.stringify({ before, after }))).toEqual(frozen);
  });
});

describe('a manual diff can never be mistaken for a resource-change history', () => {
  const snapshotDiff = diffSnapshots(makeSnapshot('a'.repeat(64), [], []), makeSnapshot('b'.repeat(64), [], []));

  it('shares no key with the result of diffSnapshots', () => {
    const manual = diffManual([], []);
    expect(Object.keys(manual).sort()).toEqual([...MANUAL_DIFF_KEYS].sort());
    const shared = Object.keys(manual).filter((key) => Object.keys(snapshotDiff).includes(key));
    expect(shared).toEqual([]);
  });

  it('has no row shaped like a change row: no `id`, no `delta`, no snapshot hashes', () => {
    const rename = op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'x' });
    const [row] = diffManual([], [rename]).asserted;
    expect(Object.keys(row ?? {}).sort()).toEqual([...MANUAL_INTENT_KEYS].sort());
    expect(Object.keys(row ?? {})).not.toContain('id');
    expect(Object.keys(row ?? {})).not.toContain('delta');
    expect(Object.keys(diffManual([], [rename]))).not.toContain('from');
    expect(Object.keys(diffManual([], [rename]))).not.toContain('to');
  });

  it('never carries the fields a change row would need — the observed ones are simply not reachable', () => {
    const rename = op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'x' });
    const serialised = JSON.stringify(diffManual([], [rename]));
    for (const field of ['"state"', '"tags"', '"rawHash"', '"exposure"', '"provenance"']) expect(serialised).not.toContain(field);
  });
});
