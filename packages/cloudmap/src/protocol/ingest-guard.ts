// SPDX-License-Identifier: MIT

/**
 * The ingest guard — the hard boundary between drawn data and observed inventory.
 *
 * A signed `cloudmap.snapshot/v1` message asserts an **observation**: an agent looked
 * at an estate and reported what was there. `manual` stays a member of the frozen
 * `SOURCES` enum because a hand-authored node must still validate as a `Resource` to
 * be contained, filtered, grouped, laid out and rendered — but such a row is authored,
 * not observed, so it may never travel inside an envelope whose Ed25519 signature
 * claims otherwise. Drawn geometry and drawn rows live in their own unsigned documents,
 * authenticated by a user session, and are never merged back into an inventory.
 *
 * The check is one field read per resource over the already-parsed JSON, so it runs
 * ahead of the full schema traversal in {@link parseEnvelope} and costs nothing on the
 * overwhelmingly common path where no row is drawn.
 */
import { CloudmapError } from '../errors.js';
import { SOURCES } from '../model/resource.js';
import type { Source } from '../model/resource.js';
import { SNAPSHOT_SCHEMA } from '../model/snapshot.js';

/**
 * Run-failure code a server reports through `config.lastRunStatus.error`, beside
 * `SCHEMA_INVALID` and `ENVELOPE_HEADER_MISMATCH` (docs/protocol/snapshot-v1.md §14).
 */
export const MANUAL_SOURCE_NOT_INGESTABLE = 'MANUAL_SOURCE_NOT_INGESTABLE';

/** Code of the {@link CloudmapError} thrown by {@link assertIngestableSources}. */
export const E_MANUAL_SOURCE_NOT_INGESTABLE = 'E_MANUAL_SOURCE_NOT_INGESTABLE';

/** `Source` values that describe authored data and are therefore refused at ingest. */
export const NON_INGESTABLE_SOURCES = Object.freeze(['manual'] as const);

/** `false` for a source a signed message may never carry. */
export const isIngestableSource = (source: string): boolean =>
  !(NON_INGESTABLE_SOURCES as readonly string[]).includes(source);

/** A `Source` a signed message may carry. */
export type IngestableSource = Exclude<Source, (typeof NON_INGESTABLE_SOURCES)[number]>;

const isIngestable = (source: Source): source is IngestableSource => isIngestableSource(source);

/**
 * `SOURCES` minus the authored ones — the vocabulary of the wire, used to narrow
 * the envelope body so the published JSON Schema encodes the same rule the guard does.
 */
export const INGESTABLE_SOURCES: readonly [IngestableSource, ...IngestableSource[]] = Object.freeze(
  SOURCES.filter(isIngestable) as [IngestableSource, ...IngestableSource[]],
);

/** Which row broke the boundary, and the code a server reports for it. */
export interface IngestGuardRejection {
  /** Always {@link MANUAL_SOURCE_NOT_INGESTABLE}. */
  readonly code: typeof MANUAL_SOURCE_NOT_INGESTABLE;
  /** Dotted path of the offending field, e.g. `resources.3.provenance.source`. */
  readonly path: string;
  /** The refused `provenance.source` value, verbatim. */
  readonly source: string;
  /** Human-readable reason, prefixed with the code. */
  readonly message: string;
}

/** Result of {@link checkIngestableSources}: never throws on untrusted input. */
export type IngestGuardResult = { readonly ok: true } | { readonly ok: false; readonly rejection: IngestGuardRejection };

const OK: IngestGuardResult = Object.freeze({ ok: true });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `provenance.source` of one row, without validating anything else about it. */
const sourceOf = (row: unknown): string | undefined => {
  if (!isRecord(row)) return undefined;
  const provenance = row['provenance'];
  if (!isRecord(provenance)) return undefined;
  const source = provenance['source'];
  return typeof source === 'string' ? source : undefined;
};

const isDrawnRow = (row: unknown): boolean => {
  const source = sourceOf(row);
  return source !== undefined && !isIngestableSource(source);
};

const reject = (index: number, source: string): IngestGuardRejection => {
  const path = `resources.${index}.provenance.source`;
  return {
    code: MANUAL_SOURCE_NOT_INGESTABLE,
    path,
    source,
    message: `${MANUAL_SOURCE_NOT_INGESTABLE}: ${path} is "${source}"; ${SNAPSHOT_SCHEMA} describes an observed inventory, so drawn data is never ingestable`,
  };
};

/**
 * The rows to scan: a snapshot or envelope body's `resources`, or a bare row list.
 *
 * The bare list is not a convenience. A composed view hands its caller a plain
 * `Resource[]` (`../manual/layout-input.ts`), so `guard(resources)` is the mistake a
 * caller reaches for first — and a guard that answers the one wrong shape with silence
 * is worse than no guard, because silence reads as a pass. `undefined` stays reserved
 * for input this guard genuinely cannot judge, which the schema reports far better.
 */
const rowsOf = (body: unknown): readonly unknown[] | undefined => {
  if (Array.isArray(body)) return body;
  if (!isRecord(body)) return undefined;
  const rows = body['resources'];
  return Array.isArray(rows) ? rows : undefined;
};

/**
 * First drawn row of a snapshot, an envelope body or a bare row list, or `undefined`
 * when every row is observed. Accepts unknown input: a body with no usable `resources`
 * array is left to the schema, which reports it far better than this guard could.
 */
export const findNonIngestableSource = (body: unknown): IngestGuardRejection | undefined => {
  const rows = rowsOf(body);
  if (rows === undefined) return undefined;
  const index = rows.findIndex(isDrawnRow);
  if (index < 0) return undefined;
  return reject(index, sourceOf(rows[index]) ?? '');
};

/** Non-throwing form of {@link assertIngestableSources}. */
export const checkIngestableSources = (body: unknown): IngestGuardResult => {
  const rejection = findNonIngestableSource(body);
  return rejection === undefined ? OK : { ok: false, rejection };
};

/**
 * Throws `CloudmapError` (`E_MANUAL_SOURCE_NOT_INGESTABLE`, message and `cause` both
 * carrying the wire code {@link MANUAL_SOURCE_NOT_INGESTABLE}) when any resource of
 * `body` carries a non-ingestable `provenance.source`.
 */
export const assertIngestableSources = (body: unknown): void => {
  const rejection = findNonIngestableSource(body);
  if (rejection !== undefined) {
    throw new CloudmapError(E_MANUAL_SOURCE_NOT_INGESTABLE, rejection.message, { cause: rejection });
  }
};
