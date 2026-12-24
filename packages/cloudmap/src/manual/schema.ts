// SPDX-License-Identifier: MIT

/**
 * The manual intent layer's wire shapes: `ManualOp`, a discriminated union of the
 * twelve human intents a map may carry, and the CLOSED allowlist of the fields an
 * intent is allowed to own.
 *
 * A cloudmap map is an observation: an agent pushes a signed snapshot and every
 * position is computed from it. Drawn data is an ASSERTION and must never become an
 * observation (ADR-15/16), so nothing here edits a snapshot — the layer is an
 * append-only op log *over* the observed graph, and {@link compose} reads the two
 * together without either one modifying the other.
 *
 * FIELD OWNERSHIP. The concept is borrowed from Kubernetes Server-Side Apply, where
 * every manager owns a named set of fields and may only write those (no Kubernetes
 * code is copied — only the idea that ownership is declared, closed and checked
 * before the write). Here the owner is always "the operator", and the ownable set is
 * exactly {@link MANUAL_FIELDS}. The check is the SCHEMA: an op naming any other
 * field is a zod parse failure, not something a downstream `if` is trusted to catch.
 * That is what keeps `state`, `tags`, `exposure` or `raw` — the observed facts — out
 * of reach of a drawing tool for good.
 */
import { z } from 'zod';

import { KindSchema, ResourceIdSchema } from '../model/resource.js';
import type { RelType } from '../model/relationship.js';
import { RelTypeSchema } from '../model/relationship.js';
import { ORDER_KEY_PATTERN } from './order.js';

/**
 * The only fields a manual op may own. Closed on purpose: widening it widens what a
 * drawing gesture can assert about an estate, which is a product decision, not a
 * refactor. Everything else on a `Resource` is observed and stays observed.
 */
export const MANUAL_FIELDS = Object.freeze(['label', 'parentId', 'hidden', 'pin', 'note', 'costAssumption'] as const);
export type ManualField = (typeof MANUAL_FIELDS)[number];
export const ManualFieldSchema = z.enum(MANUAL_FIELDS).describe('Closed allowlist of the fields a manual op may own');

/** The op kinds, in declaration order. */
export const MANUAL_OPS = Object.freeze([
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
] as const);
export type ManualOpKind = (typeof MANUAL_OPS)[number];

/** Prefix every hand-drawn relationship type carries, so an assertion is never mistaken for an observed edge. */
export const MANUAL_REL_PREFIX = 'manual:';

/** `manualRelType('depends_on')` → `manual:depends_on`. */
export const manualRelType = (base: string): RelType => `${MANUAL_REL_PREFIX}${base}`;

/** Whether a relationship type was drawn by hand. */
export const isManualRelType = (type: string): boolean => type.startsWith(MANUAL_REL_PREFIX);

const UINT32_MAX = 4_294_967_295;

/** Where the operator pinned a node on the canvas; ELK still lays out everything else around it. */
export const PinSchema = z.strictObject({ x: z.number().finite(), y: z.number().finite() }).meta({ id: 'ManualPin' });
export type Pin = z.infer<typeof PinSchema>;

/** An operator's cost assumption: an assertion, never merged into `Resource.cost`, which stays observed. */
export const CostAssumptionSchema = z
  .strictObject({
    monthlyEstimate: z.number().nonnegative(),
    currency: z.enum(['USD', 'EUR']),
    rationale: z.string().max(2_000).optional(),
  })
  .meta({ id: 'ManualCostAssumption' });
export type CostAssumption = z.infer<typeof CostAssumptionSchema>;

/**
 * What every op carries beside its payload. `version` / `versionNonce` / `updated` /
 * `isDeleted` are the last-write-wins quadruple reconcile.ts compares; `actor` is who
 * asserted it and `opId` is the stable identity of the assertion across its revisions.
 */
const ENVELOPE = {
  opId: z.string().min(1).max(128).describe('Stable across revisions of the same assertion'),
  version: z.number().int().min(1).describe('Monotonic per opId'),
  versionNonce: z.number().int().min(0).max(UINT32_MAX).describe('Random tie-break; the LOWEST wins'),
  updated: z.number().int().min(0).describe('Epoch ms; provenance only, never an ordering input'),
  isDeleted: z.boolean().describe('Tombstone: the assertion is withdrawn, the row is kept'),
  actor: z.string().min(1).max(256),
} as const;

const OrderKeySchema = z.string().regex(ORDER_KEY_PATTERN).describe('Fractional index (see order.ts)');

/** A node the operator drew: not observed by any agent, but carrying an id of the same shape. */
export const NodeAddOpSchema = z.strictObject({
  op: z.literal('node.add'),
  field: z.literal('label'),
  nodeId: ResourceIdSchema,
  label: z.string().min(1).max(512),
  kind: KindSchema.optional(),
  parentId: ResourceIdSchema.nullable().default(null),
  order: OrderKeySchema.optional(),
  ...ENVELOPE,
});

export const NodeRenameOpSchema = z.strictObject({
  op: z.literal('node.rename'),
  field: z.literal('label'),
  nodeId: ResourceIdSchema,
  label: z.string().min(1).max(512),
  ...ENVELOPE,
});

export const NodeReparentOpSchema = z.strictObject({
  op: z.literal('node.reparent'),
  field: z.literal('parentId'),
  nodeId: ResourceIdSchema,
  parentId: ResourceIdSchema.nullable(),
  order: OrderKeySchema.optional(),
  ...ENVELOPE,
});

export const NodeHideOpSchema = z.strictObject({
  op: z.literal('node.hide'),
  field: z.literal('hidden'),
  nodeId: ResourceIdSchema,
  hidden: z.boolean(),
  ...ENVELOPE,
});

/** Owns no field: promotion re-targets assertions at an observed id, it asserts nothing about the node. */
export const NodePromoteOpSchema = z.strictObject({
  op: z.literal('node.promote'),
  nodeId: ResourceIdSchema.describe('The drawn node'),
  observedId: ResourceIdSchema.describe('The resource an agent has since observed'),
  ...ENVELOPE,
});

/** Owns no field: an edge is its own row, not a field of a node. */
export const EdgeAddOpSchema = z.strictObject({
  op: z.literal('edge.add'),
  relType: RelTypeSchema.describe('Conventionally prefixed `manual:` — the open union needs no schema change'),
  from: ResourceIdSchema,
  to: ResourceIdSchema,
  ...ENVELOPE,
});

export const EdgeHideOpSchema = z.strictObject({
  op: z.literal('edge.hide'),
  field: z.literal('hidden'),
  edgeKey: z.string().min(1).describe('`${type}|${from}|${to}`'),
  hidden: z.boolean(),
  ...ENVELOPE,
});

export const PinSetOpSchema = z.strictObject({
  op: z.literal('pin.set'),
  field: z.literal('pin'),
  nodeId: ResourceIdSchema,
  pin: PinSchema.nullable().describe('null unpins and hands the node back to the layout engine'),
  ...ENVELOPE,
});

export const NoteAddOpSchema = z.strictObject({
  op: z.literal('note.add'),
  field: z.literal('note'),
  nodeId: ResourceIdSchema,
  noteId: z.string().min(1).max(128),
  body: z.string().max(8_000),
  ...ENVELOPE,
});

export const NoteEditOpSchema = z.strictObject({
  op: z.literal('note.edit'),
  field: z.literal('note'),
  nodeId: ResourceIdSchema,
  noteId: z.string().min(1).max(128),
  body: z.string().max(8_000),
  ...ENVELOPE,
});

export const NoteRemoveOpSchema = z.strictObject({
  op: z.literal('note.remove'),
  field: z.literal('note'),
  nodeId: ResourceIdSchema,
  noteId: z.string().min(1).max(128),
  ...ENVELOPE,
});

export const CostAssumeOpSchema = z.strictObject({
  op: z.literal('cost.assume'),
  field: z.literal('costAssumption'),
  nodeId: ResourceIdSchema,
  costAssumption: CostAssumptionSchema.nullable(),
  ...ENVELOPE,
});

/** One human intent over the observed graph. */
export const ManualOpSchema = z
  .discriminatedUnion('op', [
    NodeAddOpSchema,
    NodeRenameOpSchema,
    NodeReparentOpSchema,
    NodeHideOpSchema,
    NodePromoteOpSchema,
    EdgeAddOpSchema,
    EdgeHideOpSchema,
    PinSetOpSchema,
    NoteAddOpSchema,
    NoteEditOpSchema,
    NoteRemoveOpSchema,
    CostAssumeOpSchema,
  ])
  .meta({ id: 'ManualOp' });
export type ManualOp = z.infer<typeof ManualOpSchema>;

/** The op as a caller writes it, before parsing: fields carrying a schema default are optional here. */
export type ManualOpInput = z.input<typeof ManualOpSchema>;

/** An append-only log of intents; order carries no meaning (see reconcile.ts). */
export const ManualOpLogSchema = z.array(ManualOpSchema);
export type ManualOpLog = readonly ManualOp[];

/** Ops that own a field of a node or an edge (everything but the two structural ones). */
export type FieldOwningOp = Extract<ManualOp, { field: ManualField }>;

/** The field an op owns, or `undefined` for the structural ops that own none. */
export const ownedField = (op: ManualOp): ManualField | undefined => ('field' in op ? op.field : undefined);

/** Parses one op; throws a `ZodError` naming the offending path (`field` for a non-allowlisted field). */
export const parseManualOp = (input: unknown): ManualOp => ManualOpSchema.parse(input);

/** Non-throwing {@link parseManualOp}. */
export const safeParseManualOp = (input: unknown): z.ZodSafeParseResult<ManualOp> => ManualOpSchema.safeParse(input);

/** Parses a whole log; throws on the first malformed op. */
export const parseManualOpLog = (input: unknown): ManualOpLog => Object.freeze(ManualOpLogSchema.parse(input));

/** The node an op targets, or `undefined` for edge ops. */
export const targetNodeId = (op: ManualOp): string | undefined => ('nodeId' in op ? op.nodeId : undefined);
