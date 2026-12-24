// SPDX-License-Identifier: MIT

/**
 * Promotion: what happens when an agent finally observes the thing the operator drew.
 *
 * The operator draws "planned cache" while it is being ordered, pins it, notes the
 * ticket on it and wires an edge to it. Weeks later a snapshot arrives carrying the
 * real cluster. The drawn node must NOT become that observation — an assertion never
 * turns into an observed fact (ADR-15/16). What happens instead is a pure op-log
 * transformation: the decorations are re-asserted against the observed id, and the
 * drawn node's own assertions are tombstoned. Both halves are appended; nothing in the
 * log is rewritten or deleted, and no snapshot is touched at any point.
 *
 * Two rules keep the result honest:
 *   - the LABEL IS NEVER CARRIED. The observed resource has an observed name; the
 *     operator's guess at what it would be called is not evidence about it.
 *   - AN EXISTING ASSERTION IS NEVER CLOBBERED. If the operator already pinned the
 *     observed node, the drawn node's pin is dropped rather than overwriting it.
 */
import { relationshipKey } from '../model/relationship.js';
import { mintOp, withdrawOp } from './ops.js';
import type { ManualOpPayload, MintOptions } from './ops.js';
import { effectiveOps, slotKey } from './reconcile.js';
import type { ManualOp, ManualOpLog } from './schema.js';

/** What a promotion will append to the log; inspect it before {@link applyPromotions} writes it. */
export interface PromotionPlan {
  /** The drawn node being retired. */
  readonly drawnId: string;
  /** The observed resource that now exists. */
  readonly observedId: string;
  /** The drawn node's decorations, re-asserted against `observedId` as fresh ops. */
  readonly carried: ManualOpLog;
  /** Tombstones of every assertion the drawn node carried, the promotion op included. */
  readonly retired: ManualOpLog;
}

/** Who promotes, when, and how the minted ops are identified (tests inject `mint` for reproducibility). */
export interface PromoteOptions {
  readonly actor: string;
  readonly now?: number;
  /** Identifiers of the n-th op a promotion mints; random when absent. */
  readonly mint?: (index: number) => { readonly opId: string; readonly versionNonce: number };
}

const mintOptionsAt = (options: PromoteOptions, index: number): MintOptions => {
  const minted = options.mint?.(index);
  return {
    actor: options.actor,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(minted === undefined ? {} : { opId: minted.opId, versionNonce: minted.versionNonce }),
  };
};

/** The ops of a drawn node that a promotion re-targets: everything but the label and the promotion itself. */
const carriable = (op: ManualOp, drawnId: string): boolean => {
  if (op.op === 'edge.add') return op.from === drawnId || op.to === drawnId;
  if (op.op === 'node.add' || op.op === 'node.rename' || op.op === 'node.promote') return false;
  return 'nodeId' in op && op.nodeId === drawnId;
};

/** Every op that mentions the drawn node at all, which is what the promotion tombstones. */
const mentions = (op: ManualOp, drawnId: string): boolean => {
  if (op.op === 'edge.add') return op.from === drawnId || op.to === drawnId;
  if (op.op === 'node.promote') return op.nodeId === drawnId;
  return 'nodeId' in op && op.nodeId === drawnId;
};

const ENVELOPE_KEYS = ['opId', 'version', 'versionNonce', 'updated', 'isDeleted', 'actor'];

/** The intent of an op, re-pointed from the drawn id at the observed one. */
const retarget = (op: ManualOp, drawnId: string, observedId: string): ManualOpPayload => {
  const payload = Object.fromEntries(Object.entries(op).filter(([key]) => !ENVELOPE_KEYS.includes(key)));
  if (op.op === 'edge.add') return { ...payload, from: op.from === drawnId ? observedId : op.from, to: op.to === drawnId ? observedId : op.to } as ManualOpPayload;
  return { ...payload, nodeId: observedId } as ManualOpPayload;
};

/**
 * The promotions the log calls for, given the ids an agent has actually observed.
 * A `node.promote` op whose `observedId` is not in `observedIds` plans nothing: the
 * operator may assert the link before the resource exists, and the link stays inert
 * until an observation backs it.
 */
export const planPromotions = (ops: ManualOpLog, observedIds: Iterable<string>, options: PromoteOptions): readonly PromotionPlan[] => {
  const live = effectiveOps(ops);
  const observed = new Set(observedIds);
  const promotions = live.flatMap((op) => (op.op === 'node.promote' && observed.has(op.observedId) ? [op] : []));
  const takenSlots = new Set(live.map((op) => slotKey(op)));

  return promotions.reduce<{ readonly plans: readonly PromotionPlan[]; readonly minted: number }>(
    (acc, promotion) => {
      const sources = live.filter((op) => carriable(op, promotion.nodeId));
      const carried = sources.reduce<{ readonly ops: readonly ManualOp[]; readonly minted: number }>(
        (inner, source) => {
          const payload = retarget(source, promotion.nodeId, promotion.observedId);
          const candidate = mintOp(payload, mintOptionsAt(options, inner.minted));
          if (takenSlots.has(slotKey(candidate))) return inner;
          return { ops: [...inner.ops, candidate], minted: inner.minted + 1 };
        },
        { ops: [], minted: acc.minted },
      );
      const retired = live
        .filter((op) => mentions(op, promotion.nodeId))
        .map((op, index) => withdrawOp(op, mintOptionsAt(options, carried.minted + index)));
      const plan: PromotionPlan = { drawnId: promotion.nodeId, observedId: promotion.observedId, carried: Object.freeze(carried.ops), retired: Object.freeze(retired) };
      return { plans: [...acc.plans, plan], minted: carried.minted + retired.length };
    },
    { plans: [], minted: 0 },
  ).plans;
};

/** Appends the plans to the log. The log is append-only: no row is rewritten and none is dropped. */
export const applyPromotions = (ops: ManualOpLog, plans: readonly PromotionPlan[]): ManualOpLog =>
  Object.freeze([...ops, ...plans.flatMap((plan) => [...plan.carried, ...plan.retired])]);

/** {@link planPromotions} followed by {@link applyPromotions}; idempotent, since a retired promotion plans nothing. */
export const promote = (ops: ManualOpLog, observedIds: Iterable<string>, options: PromoteOptions): ManualOpLog =>
  applyPromotions(ops, planPromotions(ops, observedIds, options));

/** The relationship key a drawn edge would carry once promoted, for a caller that wants to look it up first. */
export const promotedEdgeKey = (op: Extract<ManualOp, { op: 'edge.add' }>, drawnId: string, observedId: string): string =>
  relationshipKey(op.relType, op.from === drawnId ? observedId : op.from, op.to === drawnId ? observedId : op.to);
