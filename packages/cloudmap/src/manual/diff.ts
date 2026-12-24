// SPDX-License-Identifier: MIT

/**
 * `diffManual` — what CHANGED IN WHAT THE OPERATOR ASSERTS between two op logs.
 *
 * This is a separate function from `diffSnapshots` in `../graph/diff.ts`, and
 * deliberately not a variant of it. `diffSnapshots` is set arithmetic over
 * observations: added / removed ids, relationship keys, and a jsondiffpatch delta per
 * changed resource — exactly the rows a host writes into a resource-change history.
 * A drawn label must never end up in that history, so the two results share no field
 * name and no row shape: there is nothing here a host could mistake for a change row
 * and persist as one (`MANUAL_DIFF_KEYS` and `MANUAL_INTENT_KEYS` are asserted
 * disjoint from the snapshot diff's in diff.test.ts).
 *
 * The unit is the SLOT (reconcile.ts), so a diff answers "which intents appeared,
 * which were revised, which were withdrawn", never "what does the estate look like now".
 */
import { relationshipKey } from '../model/relationship.js';
import { reconcileBySlot } from './reconcile.js';
import type { ManualField, ManualOp, ManualOpKind, ManualOpLog } from './schema.js';

/** One intent, as the operator currently asserts it. */
export interface ManualIntent {
  /** The slot the intent owns (see `slotKey`). */
  readonly slot: string;
  readonly intent: ManualOpKind;
  /** The node id the intent decorates, or the relationship key for an edge intent. */
  readonly target: string;
  /** The owned field, or `null` for the structural intents that own none. */
  readonly field: ManualField | null;
  readonly actor: string;
  /** Epoch ms the assertion was last written (provenance). */
  readonly at: number;
  /** What is being asserted: the label, the parent id, the pin, the note body, the cost assumption. */
  readonly assertion: unknown;
}

/** The keys of a {@link ManualIntent}; asserted disjoint from a snapshot change row's. */
export const MANUAL_INTENT_KEYS = Object.freeze(['slot', 'intent', 'target', 'field', 'actor', 'at', 'assertion'] as const);

/** What changed between two op logs. No `added` / `removed` / `changed` — those belong to observations. */
export interface ManualDiff {
  readonly asserted: readonly ManualIntent[];
  readonly revised: readonly ManualIntent[];
  readonly withdrawn: readonly ManualIntent[];
}

/** The keys of a {@link ManualDiff}; asserted disjoint from `SnapshotDiff`'s. */
export const MANUAL_DIFF_KEYS = Object.freeze(['asserted', 'revised', 'withdrawn'] as const);

const targetOf = (op: ManualOp): string => {
  if (op.op === 'edge.add') return relationshipKey(op.relType, op.from, op.to);
  if (op.op === 'edge.hide') return op.edgeKey;
  return op.nodeId;
};

const assertionOf = (op: ManualOp): unknown => {
  switch (op.op) {
    case 'node.add':
    case 'node.rename':
      return op.label;
    case 'node.reparent':
      return op.parentId;
    case 'node.hide':
    case 'edge.hide':
      return op.hidden;
    case 'node.promote':
      return op.observedId;
    case 'edge.add':
      return op.relType;
    case 'pin.set':
      return op.pin;
    case 'note.add':
    case 'note.edit':
      return op.body;
    case 'note.remove':
      return null;
    default:
      return op.costAssumption;
  }
};

const toIntent = (slot: string, op: ManualOp): ManualIntent => ({
  slot,
  intent: op.op,
  target: targetOf(op),
  field: 'field' in op ? op.field : null,
  actor: op.actor,
  at: op.updated,
  assertion: assertionOf(op),
});

const liveSlots = (ops: ManualOpLog): ReadonlyMap<string, ManualOp> =>
  new Map([...reconcileBySlot(ops)].filter(([, op]) => !op.isDeleted));

/** Every intent a log currently asserts, sorted by slot; tombstoned slots are absent. */
export const manualIntents = (ops: ManualOpLog): readonly ManualIntent[] =>
  Object.freeze(
    [...liveSlots(ops)]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([slot, op]) => toIntent(slot, op)),
  );

const sameAssertion = (a: ManualOp, b: ManualOp): boolean =>
  a.opId === b.opId && a.version === b.version && a.versionNonce === b.versionNonce && JSON.stringify(assertionOf(a)) === JSON.stringify(assertionOf(b));

/**
 * Intents asserted, revised or withdrawn between two logs. Pure: neither log is
 * modified, and the result depends on the reconciled slots, not on op order.
 */
export const diffManual = (before: ManualOpLog, after: ManualOpLog): ManualDiff => {
  const was = liveSlots(before);
  const is = liveSlots(after);
  const slots = [...new Set([...was.keys(), ...is.keys()])].sort();
  const rows = slots.map((slot) => ({ slot, was: was.get(slot), is: is.get(slot) }));
  return {
    asserted: Object.freeze(rows.flatMap((row) => (row.was === undefined && row.is !== undefined ? [toIntent(row.slot, row.is)] : []))),
    revised: Object.freeze(rows.flatMap((row) => (row.was !== undefined && row.is !== undefined && !sameAssertion(row.was, row.is) ? [toIntent(row.slot, row.is)] : []))),
    withdrawn: Object.freeze(rows.flatMap((row) => (row.was !== undefined && row.is === undefined ? [toIntent(row.slot, row.was)] : []))),
  };
};
