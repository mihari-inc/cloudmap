// SPDX-License-Identifier: MIT

/** Snapshot, Coverage, SnapshotDiff schemas plus `validateSnapshot()`. */
import { z } from 'zod';

import { MAX_LISTED_ISSUES, boundedSafeParse, issuesLeft } from '../bounded-parse.js';
import { CloudmapError } from '../errors.js';
import { SHA256_HEX_PATTERN, contentHash } from './ids.js';
import { RelationshipSchema } from './relationship.js';
import type { Relationship } from './relationship.js';
import { ProviderIdSchema, ResourceIdSchema, ResourceSchema, ScopeRefSchema, TimestampSchema } from './resource.js';
import type { Resource } from './resource.js';

/** Identifier of the frozen, additive-only wire schema. */
export const SNAPSHOT_SCHEMA = 'cloudmap.snapshot/v1' as const;
export type SnapshotSchemaId = typeof SNAPSHOT_SCHEMA;

/** Error code thrown by {@link validateSnapshot}. */
export const E_SNAPSHOT_INVALID = 'E_SNAPSHOT_INVALID';

export const COVERAGE_STATUSES = Object.freeze(['ok', 'denied', 'throttled', 'timeout', 'truncated', 'unsupported'] as const);

/** Per (provider, region, service) discovery outcome. Partial results are normal, never thrown. */
export const CoverageSchema = z
  .object({
    provider: ProviderIdSchema,
    region: z.string().optional(),
    service: z.string(),
    status: z.enum(COVERAGE_STATUSES),
    rows: z.number().int().nonnegative().optional(),
    error: z.string().optional().describe('Human-readable failure; the field is `error`, never `message`'),
  })
  .meta({ id: 'Coverage' });
export type Coverage = z.infer<typeof CoverageSchema>;

export const SnapshotStatsSchema = z
  .object({
    resources: z.number().int().nonnegative(),
    relationships: z.number().int().nonnegative(),
    byKind: z.record(z.string(), z.number().int().nonnegative()),
  })
  .meta({ id: 'SnapshotStats' });
export type SnapshotStats = z.infer<typeof SnapshotStatsSchema>;

export const SNAPSHOT_KINDS = Object.freeze(['live', 'declared'] as const);

/** A complete, self-describing picture of an estate at one instant. */
export const SnapshotSchema = z
  .object({
    schema: z.literal(SNAPSHOT_SCHEMA),
    id: z.string().regex(SHA256_HEX_PATTERN).describe('=== contentHash(snapshot); content-derived and deterministic'),
    takenAt: TimestampSchema,
    kind: z.enum(SNAPSHOT_KINDS).describe('live = observed; declared = from IaC state/plan'),
    ref: z.string().optional().describe('Deploy sha or tfstate serial+lineage for declared snapshots'),
    scopes: z.array(ScopeRefSchema),
    coverage: z.array(CoverageSchema),
    resources: z.array(ResourceSchema),
    relationships: z.array(RelationshipSchema),
    stats: SnapshotStatsSchema,
  })
  .meta({ title: 'cloudmap snapshot v1', description: 'A complete, self-describing picture of an estate at one instant' });
export type Snapshot = z.infer<typeof SnapshotSchema>;

/** Result of `diffSnapshots(a, b)`: set arithmetic on ids/rawHash plus per-resource deltas. */
export const SnapshotDiffSchema = z
  .object({
    from: z.string().describe('contentHash of the older snapshot'),
    to: z.string().describe('contentHash of the newer snapshot'),
    added: z.array(ResourceIdSchema),
    removed: z.array(ResourceIdSchema),
    changed: z.array(z.object({ id: ResourceIdSchema, delta: z.unknown().describe('jsondiffpatch Delta over normalized + raw') })),
    relAdded: z.array(z.string()),
    relRemoved: z.array(z.string()),
  })
  .meta({ id: 'SnapshotDiff' });
export type SnapshotDiff = z.infer<typeof SnapshotDiffSchema>;

/** One validation problem, path in dotted form (`resources.3.id`). */
export interface SnapshotIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type SnapshotValidation = { readonly ok: true; readonly snapshot: Snapshot } | { readonly ok: false; readonly issues: readonly SnapshotIssue[] };

const toIssue = (issue: z.core.$ZodIssue): SnapshotIssue => ({
  path: issue.path.map(String).join('.'),
  code: issue.code,
  message: issue.message,
});

export { MAX_LISTED_ISSUES };

/** Validates without throwing. Lists the first {@link MAX_LISTED_ISSUES} issues at most. */
export const safeValidateSnapshot = (input: unknown): SnapshotValidation => {
  const result = boundedSafeParse(SnapshotSchema, input);
  return result.success
    ? { ok: true, snapshot: result.data }
    : { ok: false, issues: Object.freeze(result.error.issues.map(toIssue)) };
};

const MAX_ISSUES_IN_MESSAGE = 5;

/** Validates a parsed JSON body; throws `CloudmapError` (`E_SNAPSHOT_INVALID`) listing the first issues. */
export const validateSnapshot = (input: unknown): Snapshot => {
  const result = safeValidateSnapshot(input);
  if (result.ok) return result.snapshot;
  const shown = result.issues.slice(0, MAX_ISSUES_IN_MESSAGE).map((i) => `${i.path || '<root>'}: ${i.message}`);
  const more = issuesLeft(result.issues.length, MAX_ISSUES_IN_MESSAGE);
  throw new CloudmapError(E_SNAPSHOT_INVALID, `Invalid ${SNAPSHOT_SCHEMA} snapshot: ${shown.join('; ')}${more}`, {
    cause: result.issues,
  });
};

/** `true` when `snapshot.id` equals the recomputed content hash. */
export const verifySnapshotId = async (snapshot: Pick<Snapshot, 'id' | 'resources' | 'relationships'>): Promise<boolean> =>
  (await contentHash(snapshot)) === snapshot.id;

/** Deterministic `stats` block (byKind keys sorted). */
export const computeStats = (resources: readonly Resource[], relationships: readonly Relationship[]): SnapshotStats => {
  const counts = resources.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] ?? 0) + 1 }), {});
  const byKind = Object.fromEntries(Object.keys(counts).sort().map((k) => [k, counts[k] ?? 0]));
  return { resources: resources.length, relationships: relationships.length, byKind };
};
