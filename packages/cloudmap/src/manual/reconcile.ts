// SPDX-License-Identifier: MIT

/**
 * Last-write-wins reconciliation of the op log.
 *
 * PORTED RULE (not code) FROM EXCALIDRAW. Excalidraw (<https://github.com/excalidraw/excalidraw>,
 * MIT — see `THIRD_PARTY_LICENSES.md`) settles concurrent edits of a scene without a
 * CRDT: every element carries a monotonic `version`, a random `versionNonce` used as a
 * tie-break where the LOWEST nonce wins, an `updated` wall-clock stamp and an
 * `isDeleted` tombstone, and reconciliation keeps, per element, the row that wins that
 * comparison. Only the rule is ported: the comparison below is written from that
 * description, and no Excalidraw source is copied or linked.
 *
 * The only adaptation is what plays the part of "an element". Here the unit is a SLOT:
 * one owned field of one target (`node|<id>|label`), one note (`note|<id>|<noteId>`),
 * or one structural assertion (`node|<id>`, `edge|<key>`). Two operators renaming the
 * same node compete; one renaming it while the other pins it do not.
 *
 * `updated` is only ever a tie-break *after* `version` and `versionNonce`, and the
 * `opId` is the final one, so the order is total and two distinct rows never tie —
 * that is what makes {@link reconcile} commutative and idempotent regardless of the
 * order the rows arrived in. A wall clock alone would not: two machines with skewed
 * clocks would reconcile to different answers.
 */
import { relationshipKey } from '../model/relationship.js';
import type { ManualOp, ManualOpLog } from './schema.js';
import { ownedField } from './schema.js';

/**
 * The unit of last-write-wins: what two ops must both name to be in conflict.
 * Structural assertions (`node.add`, `node.promote`, `edge.add`) own no field and get
 * their own slot; every other op is keyed by its target and the field it owns.
 */
export const slotKey = (op: ManualOp): string => {
  switch (op.op) {
    case 'node.add':
      return `node|${op.nodeId}`;
    case 'node.promote':
      return `promote|${op.nodeId}`;
    case 'edge.add':
      return `edge|${relationshipKey(op.relType, op.from, op.to)}`;
    case 'edge.hide':
      return `edge|${op.edgeKey}|hidden`;
    case 'note.add':
    case 'note.edit':
    case 'note.remove':
      return `note|${op.nodeId}|${op.noteId}`;
    default:
      return `node|${op.nodeId}|${ownedField(op) ?? ''}`;
  }
};

/**
 * The winner of two ops on the same slot: higher `version`, then LOWEST `versionNonce`,
 * then later `updated`, then lowest `opId`. Total, so the result never depends on which
 * of the two was seen first.
 */
export const reconcileOp = (a: ManualOp, b: ManualOp): ManualOp => {
  if (a.version !== b.version) return a.version > b.version ? a : b;
  if (a.versionNonce !== b.versionNonce) return a.versionNonce < b.versionNonce ? a : b;
  if (a.updated !== b.updated) return a.updated > b.updated ? a : b;
  return a.opId <= b.opId ? a : b;
};

/**
 * One winner per slot, sorted by slot key. Pure, commutative (any permutation of the
 * input reconciles to the same array) and idempotent (`reconcile(reconcile(x))` equals
 * `reconcile(x)`), because the comparison is a total order over the rows of a slot and
 * the output is sorted by a key derived from the row, never from its position.
 *
 * Tombstones are kept: a withdrawn assertion is still the newest thing said about its
 * slot, and dropping it here would let an older revision win on the next merge.
 */
export const reconcile = (ops: ManualOpLog): ManualOpLog => {
  // One Map, filled in place: copying it for each op makes the cost grow with the square of the log.
  const winners = new Map<string, ManualOp>();
  for (const op of ops) {
    const key = slotKey(op);
    const previous = winners.get(key);
    winners.set(key, previous === undefined ? op : reconcileOp(previous, op));
  }
  return Object.freeze(
    [...winners.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, op]) => op),
  );
};

/** {@link reconcile} without the tombstones: the intents that currently apply. */
export const effectiveOps = (ops: ManualOpLog): ManualOpLog => Object.freeze(reconcile(ops).filter((op) => !op.isDeleted));

/** The reconciled log indexed by slot, for callers that look one slot up rather than scan. */
export const reconcileBySlot = (ops: ManualOpLog): ReadonlyMap<string, ManualOp> => new Map(reconcile(ops).map((op) => [slotKey(op), op]));
