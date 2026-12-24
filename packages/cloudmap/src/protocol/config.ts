// SPDX-License-Identifier: MIT

/**
 * Server → agent side of the contract: the `config` response (the only back-pressure
 * mechanism), the error body and the normative error-code table. Vendor-neutral.
 */
import { z } from 'zod';

import { CloudmapError } from '../errors.js';

export const E_CONFIG_INVALID = 'E_CONFIG_INVALID';

/** The four neutral scope statuses an agent keys its back-off on. */
export const SCOPE_STATUSES = Object.freeze(['pending', 'active', 'quota', 'disabled'] as const);
export const ScopeStatusSchema = z
  .enum(SCOPE_STATUSES)
  .meta({ id: 'ScopeStatus', description: 'pending = awaiting approval; active = pushes applied; quota = applied but truncated to maxResources; disabled = every push refused' });
export type ScopeStatus = z.infer<typeof ScopeStatusSchema>;

/** Retired vocabulary, mapped once and never emitted. */
const LEGACY_SCOPE_STATUS: Readonly<Record<string, ScopeStatus>> = Object.freeze({
  accepted: 'active',
  pending: 'pending',
  paused: 'quota',
  rejected: 'disabled',
  active: 'active',
  quota: 'quota',
  disabled: 'disabled',
});

/** Maps a current or retired status word to the v1 vocabulary; `undefined` for anything else. */
export const normalizeScopeStatus = (value: string): ScopeStatus | undefined => LEGACY_SCOPE_STATUS[value];

export const RUN_STATUSES = Object.freeze(['ok', 'partial', 'failed'] as const);
export const RunStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** How a server reports a worker-side failure the API could not see. */
export const LastRunStatusSchema = z
  .object({
    seq: z.number().int().positive(),
    status: RunStatusSchema,
    error: z.string().optional().describe('e.g. SCHEMA_INVALID:<path>, ENVELOPE_HEADER_MISMATCH, INFLATED_TOO_LARGE'),
  })
  .meta({ id: 'LastRunStatus' });
export type LastRunStatus = z.infer<typeof LastRunStatusSchema>;

export const AgentConfigSchema = z
  .object({
    fullIntervalMin: z.number().int().positive().describe('Minutes between full snapshots'),
    deltaIntervalSec: z.number().int().positive().describe('Seconds between deltas'),
    excludedKinds: z.array(z.string()).describe('Kinds the agent must not send'),
    maxResources: z.number().int().nonnegative().describe('Resource cap; beyond it the server truncates deterministically, never refuses'),
    scopeStatus: ScopeStatusSchema,
    reason: z.string().optional().describe('Human-readable explanation of scopeStatus'),
    retryAfterSec: z.number().int().nonnegative().optional(),
    lastRunStatus: LastRunStatusSchema.optional(),
  })
  .meta({ id: 'AgentConfig' });
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

/** Body of `GET config`, of every `202`, and of `hello` on a known pair. */
export const ConfigResponseSchema = z
  .object({
    sourceId: z.string().min(1).describe('Opaque server-chosen channel id bound into every signature (channelId in older notes)'),
    accepted: z.boolean().optional().describe('POST responses only'),
    lastSeq: z.number().int().nonnegative().optional().describe('POST responses only'),
    runId: z.string().optional().describe('POST responses only, when a run was enqueued'),
    config: AgentConfigSchema,
  })
  .meta({ id: 'ConfigResponse' });
export type ConfigResponse = z.infer<typeof ConfigResponseSchema>;

/** Body of any 4xx/5xx. */
export const ErrorBodySchema = z
  .object({
    error: z.object({
      code: z.string().min(1),
      message: z.string(),
      url: z.string().optional().describe('Documentation link'),
    }),
  })
  .meta({ id: 'ErrorBody' });
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

const MAX_ISSUES = 5;

/** Parses a config response; throws `CloudmapError` (`E_CONFIG_INVALID`) with the first issues. */
export const parseConfigResponse = (input: unknown): ConfigResponse => {
  const result = ConfigResponseSchema.safeParse(input);
  if (result.success) return result.data;
  const shown = result.error.issues.slice(0, MAX_ISSUES).map((i) => `${i.path.map(String).join('.') || '<root>'}: ${i.message}`);
  throw new CloudmapError(E_CONFIG_INVALID, `Invalid config response: ${shown.join('; ')}`, { cause: result.error.issues });
};

/** One row of the normative error table. */
export interface WireError {
  readonly code: string;
  readonly status: number;
  readonly description: string;
}

const HTTP = { badRequest: 400, unauthorized: 401, forbidden: 403, conflict: 409, tooLarge: 413, unsupportedMedia: 415, tooMany: 429 } as const;

/** Error codes a compliant server answers with (body = {@link ErrorBodySchema}). */
export const WIRE_ERRORS: readonly WireError[] = Object.freeze([
  { code: 'BAD_HEADERS', status: HTTP.badRequest, description: 'A signed X-Cloudmap-* header or X-Cloudmap-Signature is missing or malformed' },
  { code: 'BAD_CHUNK', status: HTTP.badRequest, description: 'X-Cloudmap-Chunk out of range or inconsistent with the seq in progress' },
  { code: 'BAD_SIGNATURE', status: HTTP.unauthorized, description: 'Signature missing, malformed, not verifying, or header key ≠ pinned key' },
  { code: 'AGENT_ID_MISMATCH', status: HTTP.unauthorized, description: 'X-Cloudmap-Agent is not the fingerprint of X-Cloudmap-Public-Key' },
  { code: 'HELLO_REQUIRED', status: HTTP.forbidden, description: 'Unknown (sourceId, agentId) pair on any route but hello; body never read' },
  { code: 'SCOPE_DISABLED', status: HTTP.forbidden, description: 'The scope is disabled; every push is refused' },
  { code: 'AGENT_KEY_MISMATCH', status: HTTP.conflict, description: 'externalId already belongs to a scope pinned to another key (expectedFingerprint in the body)' },
  { code: 'CHUNK_MISMATCH', status: HTTP.conflict, description: 'Re-sent chunk of an incomplete seq with different bytes' },
  { code: 'CHUNK_TOO_LARGE', status: HTTP.tooLarge, description: 'Compressed chunk above 10 MB' },
  { code: 'CONTROL_MESSAGE_TOO_LARGE', status: HTTP.tooLarge, description: 'Control message above 4 KB' },
  { code: 'CONTROL_MESSAGE_MUST_BE_PLAIN', status: HTTP.unsupportedMedia, description: 'Control message sent with a Content-Encoding other than identity' },
  { code: 'RATE_LIMITED', status: HTTP.tooMany, description: 'Per-agent or per-source request limit' },
  { code: 'BYTE_BUDGET', status: HTTP.tooMany, description: 'Per-source daily byte budget exhausted' },
  { code: 'PENDING_SCOPE_LIMIT', status: HTTP.tooMany, description: 'Too many pending scopes on this source' },
]);

/** HTTP status of a wire error code; `undefined` for unknown codes. */
export const wireErrorStatus = (code: string): number | undefined => WIRE_ERRORS.find((e) => e.code === code)?.status;

/**
 * Worker-side failures reported through `config.lastRunStatus.error` (prefix for
 * SCHEMA_INVALID:<path>). `MANUAL_SOURCE_NOT_INGESTABLE` is the ingest guard: the signed
 * contract describes an observed inventory, so a resource whose `provenance.source` is
 * `manual` is refused instead of stored (see `./ingest-guard.ts`).
 */
export const RUN_ERROR_CODES = Object.freeze([
  'SCHEMA_INVALID',
  'ENVELOPE_HEADER_MISMATCH',
  'INFLATED_TOO_LARGE',
  'MANUAL_SOURCE_NOT_INGESTABLE',
] as const);
export type RunErrorCode = (typeof RUN_ERROR_CODES)[number];
