// SPDX-License-Identifier: MIT

/**
 * The `cloudmap.snapshot/v1` envelope, the signed `X-Cloudmap-*` headers and the
 * three plain control messages (`hello`, `heartbeat`, `rotate-key`). Headers are
 * authoritative: the body carries no duplicate chunk object and must agree with them.
 */
import { z } from 'zod';

import { boundedSafeParse } from '../bounded-parse.js';
import { CloudmapError } from '../errors.js';
import { canonicalJson } from '../model/ids.js';
import { ResourceProvenanceSchema, ResourceSchema, ScopeRefSchema, TimestampSchema } from '../model/resource.js';
import type { Resource } from '../model/resource.js';
import { RelationshipSchema } from '../model/relationship.js';
import { CoverageSchema, SNAPSHOT_SCHEMA, SnapshotStatsSchema } from '../model/snapshot.js';
import type { Snapshot } from '../model/snapshot.js';
import { INGESTABLE_SOURCES, assertIngestableSources } from './ingest-guard.js';
import { parseSeq } from './seq.js';

export const E_BAD_HEADERS = 'E_BAD_HEADERS';
export const E_ENVELOPE_INVALID = 'E_ENVELOPE_INVALID';
export const E_CONTROL_MESSAGE_TOO_LARGE = 'E_CONTROL_MESSAGE_TOO_LARGE';
export const E_CONTROL_MESSAGE_INVALID = 'E_CONTROL_MESSAGE_INVALID';

/** Control messages are plain `application/json` bodies of at most 4 KB, never compressed. */
export const MAX_CONTROL_MESSAGE_BYTES = 4096;
/** First two bytes of any gzip stream. */
export const GZIP_MAGIC = Object.freeze([0x1f, 0x8b] as const);

/** `X-Cloudmap-Kind` values (the *message* kind). */
export const MESSAGE_KINDS = Object.freeze(['hello', 'snapshot', 'delta', 'declared', 'heartbeat', 'rotate-key'] as const);
export const MessageKindSchema = z.enum(MESSAGE_KINDS).meta({ id: 'MessageKind', description: 'Value of the X-Cloudmap-Kind header' });
export type MessageKind = z.infer<typeof MessageKindSchema>;

/** Kinds carried by a gzip envelope body (`EnvelopeKind` ⊂ `MessageKind`). */
export const ENVELOPE_KINDS = Object.freeze(['snapshot', 'delta', 'declared'] as const);
export const EnvelopeKindSchema = z.enum(ENVELOPE_KINDS);
export type EnvelopeKind = z.infer<typeof EnvelopeKindSchema>;

/** Kinds carried by a plain ≤ 4 KB control body. */
export const CONTROL_KINDS = Object.freeze(['hello', 'heartbeat', 'rotate-key'] as const);
export type ControlKind = (typeof CONTROL_KINDS)[number];
export const isControlKind = (kind: MessageKind): kind is ControlKind => (CONTROL_KINDS as readonly string[]).includes(kind);

/** Wire names of the headers. The first six are signed; `publicKeyNew` joins them on `rotate-key`. */
export const HEADER_NAMES = Object.freeze({
  agent: 'X-Cloudmap-Agent',
  scope: 'X-Cloudmap-Scope',
  seq: 'X-Cloudmap-Seq',
  chunk: 'X-Cloudmap-Chunk',
  kind: 'X-Cloudmap-Kind',
  publicKey: 'X-Cloudmap-Public-Key',
  publicKeyNew: 'X-Cloudmap-Public-Key-New',
  signature: 'X-Cloudmap-Signature',
  signatureNew: 'X-Cloudmap-Signature-New',
} as const);

/** `<index>/<total>`, 0-based; `0/1` on control messages. */
export interface ChunkPosition {
  readonly index: number;
  readonly total: number;
}

/** The signed headers, parsed. */
export interface SignedHeaders {
  /** `X-Cloudmap-Agent` — the agent id = fingerprint of `publicKey`. */
  readonly agent: string;
  /** `X-Cloudmap-Scope` — `ScopeRef.externalId`. */
  readonly scope: string;
  /** `X-Cloudmap-Seq` — positive, strictly increasing per agent. */
  readonly seq: number;
  /** `X-Cloudmap-Chunk`. */
  readonly chunk: ChunkPosition;
  /** `X-Cloudmap-Kind`. */
  readonly kind: MessageKind;
  /** `X-Cloudmap-Public-Key` — base64 raw Ed25519 public key, required on every signed request. */
  readonly publicKey: string;
  /** `X-Cloudmap-Public-Key-New` — `rotate-key` only. */
  readonly publicKeyNew?: string;
}

const AgentIdSchema = z.string().min(1).describe('= fingerprint(publicKey)');
const VersionSchema = z.string().min(1);

export const EnvelopeAgentSchema = z.object({
  id: AgentIdSchema,
  version: VersionSchema,
  publicKey: z.string().min(1).describe('base64 raw Ed25519 public key; === X-Cloudmap-Public-Key'),
  engineVersion: VersionSchema,
});

/**
 * `provenance.source` a signed message may carry: the frozen `Source` enum minus the
 * authored values. The model keeps `manual` — a drawn node still has to validate as a
 * `Resource` — but the wire does not, so the published JSON Schema encodes the same
 * refusal the ingest guard makes (docs/protocol/snapshot-v1.md §14).
 */
export const IngestableSourceSchema = z.enum(INGESTABLE_SOURCES).describe('Observed sources only; `manual` is never ingestable');

/**
 * A `Resource` as it may appear on the wire: the model `Resource` with `provenance.source`
 * narrowed at run time and in the generated JSON Schema. The static type stays `Resource`
 * — the wire type is a strict subset of it, and every caller already holds `Resource`s —
 * so the narrowing is a validation rule, never a second model type to convert to.
 */
export const IngestableResourceSchema: z.ZodType<Resource> = ResourceSchema.extend({
  provenance: ResourceProvenanceSchema.extend({ source: IngestableSourceSchema }),
}).meta({ id: 'IngestableResource', description: 'A Resource observed by an agent: the model Resource with provenance.source narrowed to the ingestable sources' });

/** The gzip body of `snapshot | delta | declared` messages (one chunk of it). */
export const EnvelopeSchema = z
  .object({
    schema: z.literal(SNAPSHOT_SCHEMA),
    agent: EnvelopeAgentSchema,
    scope: ScopeRefSchema,
    seq: z.number().int().positive().describe('=== X-Cloudmap-Seq'),
    kind: EnvelopeKindSchema.describe('=== X-Cloudmap-Kind; snapshot/declared ⇒ Snapshot.kind live/declared; delta ⇒ patch on the last accepted live snapshot'),
    observedAt: TimestampSchema,
    ref: z.string().optional().describe('Deploy sha or tfstate serial+lineage (declared)'),
    coverage: z.array(CoverageSchema),
    stats: SnapshotStatsSchema,
    resources: z.array(IngestableResourceSchema),
    relationships: z.array(RelationshipSchema),
    deleted: z.array(z.object({ id: z.string().min(1) })).describe('Resource ids removed since the previous message (delta)'),
  })
  .meta({ id: 'Envelope', description: 'Body of snapshot/delta/declared messages; every chunk repeats the head and carries a slice of resources, relationships and deleted' });
export type Envelope = z.infer<typeof EnvelopeSchema>;

/** `hello` — sent before the first snapshot and after every restart; registers a new pair as `pending`. */
export const HelloSchema = z
  .object({
    agent: z.object({ id: AgentIdSchema, version: VersionSchema, engineVersion: VersionSchema }),
    scope: ScopeRefSchema,
    statsByKind: z.record(z.string(), z.number().int().nonnegative()),
  })
  .meta({ id: 'Hello' });
export type Hello = z.infer<typeof HelloSchema>;

/** `heartbeat` — only a valid signature moves liveness. */
export const HeartbeatSchema = z
  .object({
    agent: z.object({ id: AgentIdSchema, version: VersionSchema }),
    scope: z.object({ externalId: z.string().min(1) }),
    stats: z.record(z.string(), z.number()).optional(),
  })
  .meta({ id: 'Heartbeat' });
export type Heartbeat = z.infer<typeof HeartbeatSchema>;

/** `rotate-key` — the new key travels in `X-Cloudmap-Public-Key-New`; signed twice. */
export const RotateKeySchema = z
  .object({
    agent: z.object({ id: AgentIdSchema }),
    scope: z.object({ externalId: z.string().min(1) }),
  })
  .meta({ id: 'RotateKey' });
export type RotateKey = z.infer<typeof RotateKeySchema>;

export type ControlMessage = Hello | Heartbeat | RotateKey;
export interface ControlBodies {
  readonly hello: Hello;
  readonly heartbeat: Heartbeat;
  readonly 'rotate-key': RotateKey;
}
const CONTROL_SCHEMAS: Readonly<Record<ControlKind, z.ZodType<ControlMessage>>> = Object.freeze({
  hello: HelloSchema,
  heartbeat: HeartbeatSchema,
  'rotate-key': RotateKeySchema,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CHUNK_PATTERN = /^(0|[1-9][0-9]*)\/([1-9][0-9]*)$/;
const CHUNK_SEPARATOR = '/';

/** Renders a chunk position as `<index>/<total>`. */
export const formatChunkHeader = (chunk: ChunkPosition): string => `${chunk.index}${CHUNK_SEPARATOR}${chunk.total}`;

/** Parses `<index>/<total>`; `undefined` unless `0 ≤ index < total`. */
export const parseChunkHeader = (text: string): ChunkPosition | undefined => {
  const match = CHUNK_PATTERN.exec(text);
  if (!match) return undefined;
  const index = Number(match[1]);
  const total = Number(match[2]);
  return Number.isSafeInteger(index) && Number.isSafeInteger(total) && index < total ? { index, total } : undefined;
};

/** Signed headers as wire name → value (Public-Key-New only when present). */
export const headersToWire = (headers: SignedHeaders): Readonly<Record<string, string>> => ({
  [HEADER_NAMES.agent]: headers.agent,
  [HEADER_NAMES.scope]: headers.scope,
  [HEADER_NAMES.seq]: String(headers.seq),
  [HEADER_NAMES.chunk]: formatChunkHeader(headers.chunk),
  [HEADER_NAMES.kind]: headers.kind,
  [HEADER_NAMES.publicKey]: headers.publicKey,
  ...(headers.publicKeyNew === undefined ? {} : { [HEADER_NAMES.publicKeyNew]: headers.publicKeyNew }),
});

/** Header accessor; return `null`/`undefined` for an absent header (Fetch `Headers.get` fits). */
export type HeaderLookup = (name: string) => string | null | undefined;

const badHeader = (name: string): CloudmapError => new CloudmapError(E_BAD_HEADERS, `Missing or malformed ${name} header`);

const requireText = (lookup: HeaderLookup, name: string): string => {
  const value = lookup(name);
  if (typeof value !== 'string' || value === '') throw badHeader(name);
  return value;
};

const isMessageKind = (value: string): value is MessageKind => (MESSAGE_KINDS as readonly string[]).includes(value);

/**
 * Parses the signed headers from a request; throws `CloudmapError` (`E_BAD_HEADERS`)
 * naming the first missing or malformed header (a server answers `400 BAD_HEADERS`).
 */
export const headersFromWire = (lookup: HeaderLookup): SignedHeaders => {
  const seq = parseSeq(requireText(lookup, HEADER_NAMES.seq));
  if (seq === undefined) throw badHeader(HEADER_NAMES.seq);
  const chunk = parseChunkHeader(requireText(lookup, HEADER_NAMES.chunk));
  if (chunk === undefined) throw badHeader(HEADER_NAMES.chunk);
  const kind = requireText(lookup, HEADER_NAMES.kind);
  if (!isMessageKind(kind)) throw badHeader(HEADER_NAMES.kind);
  const publicKeyNew = lookup(HEADER_NAMES.publicKeyNew);
  return {
    agent: requireText(lookup, HEADER_NAMES.agent),
    scope: requireText(lookup, HEADER_NAMES.scope),
    seq,
    chunk,
    kind,
    publicKey: requireText(lookup, HEADER_NAMES.publicKey),
    ...(typeof publicKeyNew === 'string' && publicKeyNew !== '' ? { publicKeyNew } : {}),
  };
};

/** Input of {@link controlHeaders}. */
export interface ControlHeadersInput {
  readonly agent: string;
  readonly scope: string;
  readonly seq: number;
  readonly kind: ControlKind;
  readonly publicKey: string;
  readonly publicKeyNew?: string;
}

/** Headers of a control message: always chunk `0/1`. */
export const controlHeaders = (input: ControlHeadersInput): SignedHeaders => ({
  agent: input.agent,
  scope: input.scope,
  seq: input.seq,
  chunk: { index: 0, total: 1 },
  kind: input.kind,
  publicKey: input.publicKey,
  ...(input.publicKeyNew === undefined ? {} : { publicKeyNew: input.publicKeyNew }),
});

/** `true` when the bytes start with the gzip magic. */
const startsWithGzipMagic = (bytes: Uint8Array): boolean => bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1];

/** Encodes a control body as plain canonical JSON; throws `E_CONTROL_MESSAGE_TOO_LARGE` above 4 KB. Never compresses. */
export const encodeControlMessage = (body: ControlMessage): Uint8Array => {
  const bytes = encoder.encode(canonicalJson(body));
  if (bytes.byteLength > MAX_CONTROL_MESSAGE_BYTES) {
    throw new CloudmapError(E_CONTROL_MESSAGE_TOO_LARGE, `Control message is ${bytes.byteLength} bytes; the limit is ${MAX_CONTROL_MESSAGE_BYTES}`);
  }
  return bytes;
};

const parseJson = (bytes: Uint8Array | string, code: string): unknown => {
  try {
    return JSON.parse(typeof bytes === 'string' ? bytes : decoder.decode(bytes)) as unknown;
  } catch (cause) {
    throw new CloudmapError(code, 'Body is not valid JSON', { cause });
  }
};

const firstIssues = (issues: readonly z.core.$ZodIssue[]): string =>
  issues.slice(0, 5).map((i) => `${i.path.map(String).join('.') || '<root>'}: ${i.message}`).join('; ');

/**
 * Decodes and validates a plain control body for `kind`; throws `E_CONTROL_MESSAGE_TOO_LARGE`
 * (> 4 KB) or `E_CONTROL_MESSAGE_INVALID` (compressed, not JSON, or not the schema of `kind`).
 */
export const decodeControlMessage = <K extends ControlKind>(kind: K, bytes: Uint8Array): ControlBodies[K] => {
  if (bytes.byteLength > MAX_CONTROL_MESSAGE_BYTES) {
    throw new CloudmapError(E_CONTROL_MESSAGE_TOO_LARGE, `Control message is ${bytes.byteLength} bytes; the limit is ${MAX_CONTROL_MESSAGE_BYTES}`);
  }
  if (startsWithGzipMagic(bytes)) throw new CloudmapError(E_CONTROL_MESSAGE_INVALID, 'Control messages must be plain JSON, never compressed');
  const result = CONTROL_SCHEMAS[kind].safeParse(parseJson(bytes, E_CONTROL_MESSAGE_INVALID));
  if (!result.success) throw new CloudmapError(E_CONTROL_MESSAGE_INVALID, `Invalid ${kind} body: ${firstIssues(result.error.issues)}`, { cause: result.error.issues });
  return result.data as ControlBodies[K];
};

/** Canonical JSON (sorted keys) of an envelope as UTF-8 — the bytes that get gzipped and chunk-capped. */
export const serializeEnvelope = (envelope: Envelope): Uint8Array => encoder.encode(canonicalJson(envelope));

/**
 * Parses an inflated envelope body; throws `CloudmapError` (`E_ENVELOPE_INVALID`) listing
 * the first issues. The ingest guard runs first — one field read per resource, ahead of
 * the full schema traversal — so a body carrying drawn data fails as
 * `E_MANUAL_SOURCE_NOT_INGESTABLE` rather than as a schema violation.
 */
export const parseEnvelope = (body: Uint8Array | string): Envelope => {
  const json = parseJson(body, E_ENVELOPE_INVALID);
  assertIngestableSources(json);
  const result = boundedSafeParse(EnvelopeSchema, json);
  if (!result.success) throw new CloudmapError(E_ENVELOPE_INVALID, `Invalid ${SNAPSHOT_SCHEMA} envelope: ${firstIssues(result.error.issues)}`, { cause: result.error.issues });
  return result.data;
};

/** Input of {@link buildEnvelope}. */
export interface BuildEnvelopeInput {
  readonly snapshot: Snapshot;
  readonly agent: Envelope['agent'];
  readonly seq: number;
  /** Defaults to `snapshot` for live snapshots and `declared` for declared ones. */
  readonly kind?: EnvelopeKind;
  readonly deleted?: Envelope['deleted'];
}

/**
 * Wraps a snapshot into a (single, not yet chunked) envelope; the first scope is the
 * pushed scope. Refuses a snapshot carrying drawn rows, so the boundary holds on the
 * sending side too: nothing constructs a signed push out of authored data.
 */
export const buildEnvelope = (input: BuildEnvelopeInput): Envelope => {
  const { snapshot } = input;
  assertIngestableSources(snapshot);
  const [scope] = snapshot.scopes;
  if (scope === undefined) throw new CloudmapError(E_ENVELOPE_INVALID, 'A snapshot needs at least one scope to be pushed');
  return {
    schema: SNAPSHOT_SCHEMA,
    agent: input.agent,
    scope,
    seq: input.seq,
    kind: input.kind ?? (snapshot.kind === 'declared' ? 'declared' : 'snapshot'),
    observedAt: snapshot.takenAt,
    ...(snapshot.ref === undefined ? {} : { ref: snapshot.ref }),
    coverage: snapshot.coverage,
    stats: snapshot.stats,
    resources: snapshot.resources,
    relationships: snapshot.relationships,
    deleted: input.deleted ?? [],
  };
};

/**
 * Names of the envelope fields that disagree with the signed headers (empty when consistent).
 * A non-empty result is the worker-side `ENVELOPE_HEADER_MISMATCH` run failure.
 */
export const checkEnvelopeHeaders = (envelope: Envelope, headers: SignedHeaders): readonly string[] =>
  [
    ['agent.id', envelope.agent.id === headers.agent],
    ['agent.publicKey', envelope.agent.publicKey === headers.publicKey],
    ['scope.externalId', envelope.scope.externalId === headers.scope],
    ['seq', envelope.seq === headers.seq],
    ['kind', envelope.kind === headers.kind],
  ]
    .filter(([, same]) => !same)
    .map(([name]) => String(name));
