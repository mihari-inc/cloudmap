// SPDX-License-Identifier: MIT

/**
 * Minting: ids for drawn nodes, and the envelope every op carries.
 *
 * DRAWN IDS ARE ENGINE IDS. A hand-drawn node gets its id from the one existing
 * helper, `resourceId(provider, typeKey, account, nativeId)` in `../model/ids.ts`,
 * with `nativeId = 'manual:<uuid v7>'`. The result is the same 26-character base32
 * string an observed resource carries, so edges, filters, overlays and the host's
 * finding-to-resource resolution all keep working on one id space. There is no
 * second namespace to teach anything about.
 *
 * AN ID IS NEVER DERIVED FROM THE LABEL. The uuid is the identity; the label is an
 * owned field that a `node.rename` op replaces. Hashing the label would make a
 * rename a delete-plus-create and silently drop the node's pin, notes and edges.
 *
 * UUID V7 IS VENDORED, ~25 LINES. The engine has no uuid dependency and must not
 * gain one for this: `uuid` and `nanoid` are both fine licences but both are a
 * runtime dependency, a lockfile entry and a supply-chain surface for what RFC 9562
 * §5.7 specifies in a paragraph — 48 bits of Unix time, then a version nibble, then
 * 74 bits of randomness from `crypto.getRandomValues`, which the engine already
 * relies on universally (the same WebCrypto surface `model/ids.ts` hashes with).
 */
import { CloudmapError } from '../errors.js';
import { RESOURCE_ID_PATTERN, resourceId } from '../model/ids.js';
import type { ProviderId } from '../model/resource.js';
import type { ManualOp, ManualOpInput } from './schema.js';
import { parseManualOp } from './schema.js';

/** Error code raised when a revision tries to change the kind of the assertion it revises. */
export const MANUAL_OP_INVALID = 'E_MANUAL_OP_INVALID';

/** Shape of a v7 uuid: version nibble `7`, variant nibble `8`/`9`/`a`/`b`. */
export const UUIDV7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** `nativeId` prefix of every drawn node, so a manual row is recognisable without a flag. */
export const MANUAL_NATIVE_ID_PREFIX = 'manual:';

/** The `typeKey` hashed into a drawn node's id (the `cm::` namespace the engine already uses for synthetic types). */
export const MANUAL_TYPE_KEY = 'cm::Manual';

const HEX = Object.freeze(Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0')));
const TIME_BYTES = 6;
const ENTROPY_BYTES = 10;

const randomBytes = (length: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(length));

/** Options of {@link uuidv7}; both are injected by tests so a minted id is reproducible. */
export interface UuidOptions {
  readonly now?: number;
  /** Exactly ten bytes of randomness (`getRandomValues` when absent). */
  readonly entropy?: Uint8Array;
}

/** A v7 uuid: 48-bit big-endian Unix time, version 7, variant 10, 74 random bits. */
export const uuidv7 = (options: UuidOptions = {}): string => {
  const millis = BigInt(options.now ?? Date.now());
  const entropy = options.entropy ?? randomBytes(ENTROPY_BYTES);
  const time = Array.from({ length: TIME_BYTES }, (_, i) => Number((millis >> BigInt(8 * (TIME_BYTES - 1 - i))) & 0xffn));
  const tail = [((entropy[0] ?? 0) & 0x0f) | 0x70, entropy[1] ?? 0, ((entropy[2] ?? 0) & 0x3f) | 0x80, ...Array.from(entropy.slice(3, ENTROPY_BYTES))];
  const hex = [...time, ...tail].map((byte) => HEX[byte] ?? '00').join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

/** `manual:<uuid v7>` — what a drawn node hashes as its `nativeId`. */
export const manualNativeId = (options: UuidOptions = {}): string => `${MANUAL_NATIVE_ID_PREFIX}${uuidv7(options)}`;

/**
 * Mints the id of a drawn node through {@link resourceId}: same recipe, same shape,
 * same 26 characters as anything an agent observed in that provider and account.
 */
export const mintManualNodeId = async (provider: ProviderId, account: string, nativeId: string = manualNativeId()): Promise<string> =>
  resourceId(provider, MANUAL_TYPE_KEY, account, nativeId);

/** Whether a string is an engine resource id (drawn or observed — they are indistinguishable by shape, on purpose). */
export const isResourceId = (value: string): boolean => RESOURCE_ID_PATTERN.test(value);

const ENVELOPE_KEYS = Object.freeze(['opId', 'version', 'versionNonce', 'updated', 'isDeleted', 'actor'] as const);

/** `Omit` that keeps a union a union instead of collapsing it to its common keys. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An op without its envelope: the intent itself, as a caller writes it (schema defaults still optional). */
export type ManualOpPayload = DistributiveOmit<ManualOpInput, (typeof ENVELOPE_KEYS)[number]>;

/** Who is asserting, when, and (for reproducible tests) with which identifiers. */
export interface MintOptions {
  readonly actor: string;
  readonly now?: number;
  readonly opId?: string;
  readonly versionNonce?: number;
}

const UINT32 = 0x1_0000_0000;

const randomNonce = (): number => globalThis.crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

const envelopeOf = (options: MintOptions, version: number, isDeleted: boolean, opId: string): Record<string, unknown> => ({
  opId,
  version,
  versionNonce: options.versionNonce ?? randomNonce() % UINT32,
  updated: options.now ?? Date.now(),
  isDeleted,
  actor: options.actor,
});

/**
 * Stamps a fresh envelope on an intent and parses the whole op, so a payload naming a
 * non-allowlisted field is refused here too — the factory is not a way around the schema.
 */
export const mintOp = (payload: ManualOpPayload, options: MintOptions): ManualOp =>
  parseManualOp({ ...payload, ...envelopeOf(options, 1, false, options.opId ?? uuidv7()) });

/** The part of an op a revision may replace: its payload, never its kind or its envelope. */
export type ManualOpPatch = Partial<DistributiveOmit<ManualOpPayload, 'op'>>;

/**
 * A new op row revising `previous`: same `opId`, `version + 1`, a fresh nonce and clock.
 * The previous row is never modified — the log is append-only, and reconcile.ts picks the
 * highest version per slot.
 */
export const reviseOp = (previous: ManualOp, patch: ManualOpPatch, options: MintOptions): ManualOp => {
  const kind = (patch as { readonly op?: string }).op;
  if (kind !== undefined && kind !== previous.op) {
    throw new CloudmapError(MANUAL_OP_INVALID, `a revision cannot change the op kind (${previous.op} -> ${kind}); withdraw it and assert a new one`);
  }
  return parseManualOp({ ...previous, ...patch, op: previous.op, ...envelopeOf(options, previous.version + 1, previous.isDeleted, previous.opId) });
};

/** Withdraws an assertion by appending its tombstone; the row stays in the log, the intent stops applying. */
export const withdrawOp = (previous: ManualOp, options: MintOptions): ManualOp =>
  parseManualOp({ ...previous, ...envelopeOf(options, previous.version + 1, true, previous.opId) });
