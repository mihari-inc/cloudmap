// SPDX-License-Identifier: MIT

/** Zod schemas and inferred types of a normalised cloud resource. */
import { z } from 'zod';

import { RESOURCE_ID_PATTERN, SHA256_HEX_PATTERN } from './ids.js';
import type { Category, Kind } from './kinds.js';
import { KNOWN_CATEGORIES, KNOWN_KINDS } from './kinds.js';

/** Providers of the v1 contract. */
export const PROVIDER_IDS = Object.freeze(['aws', 'azure', 'gcp', 'kubernetes', 'terraform'] as const);
export const ProviderIdSchema = z.enum(PROVIDER_IDS).describe('Target cloud after alias resolution; terraform only for unaliased rows');
export type ProviderId = z.infer<typeof ProviderIdSchema>;

/** Normalised lifecycle states. */
export const STATES = Object.freeze([
  'running',
  'stopped',
  'pending',
  'terminated',
  'available',
  'creating',
  'deleting',
  'error',
  'unknown',
] as const);
export const StateSchema = z.enum(STATES);
export type State = z.infer<typeof StateSchema>;

/** Where a row was observed. */
export const SOURCES = Object.freeze([
  'aws-sdk',
  'aws-config',
  'azure-arg',
  'gcp-cai',
  'k8s-api',
  'terraform-state',
  'terraform-plan',
  'pulumi',
  'cloudformation',
  'otel',
  'manual',
] as const);
export const SourceSchema = z.enum(SOURCES);
export type Source = z.infer<typeof SourceSchema>;

/** Network exposure classification. */
export const EXPOSURES = Object.freeze(['public', 'internal', 'none', 'unknown'] as const);
export const ExposureSchema = z.enum(EXPOSURES);
export type Exposure = z.infer<typeof ExposureSchema>;

/** Open union kept as a plain string on the wire; documented values in {@link KNOWN_KINDS}. */
export const KindSchema: z.ZodType<Kind, string> = z
  .string()
  .min(1)
  .describe(`Open union. Documented kinds: ${KNOWN_KINDS.join(', ')}. Consumers treat other values as unknown.`);

/** Open union kept as a plain string on the wire; documented values in {@link KNOWN_CATEGORIES}. */
export const CategorySchema: z.ZodType<Category, string> = z
  .string()
  .min(1)
  .describe(`Open union. Documented categories: ${KNOWN_CATEGORIES.join(', ')}.`);

/** A 26-character engine id. */
export const ResourceIdSchema = z.string().regex(RESOURCE_ID_PATTERN).describe('base32(sha256(providerId|typeKey|account|nativeId))[0:26]');

/** ISO-8601 timestamp with `Z` or an offset. */
export const TimestampSchema = z.iso.datetime({ offset: true });

/** Per-resource placement: account (cluster uid for Kubernetes), region, zone. */
export const ScopeSchema = z
  .object({
    provider: ProviderIdSchema,
    account: z.string().min(1).describe('Account id, subscription id, project id or cluster uid'),
    region: z.string().min(1).optional(),
    zone: z.string().min(1).optional(),
  })
  .meta({ id: 'Scope' });
export type Scope = z.infer<typeof ScopeSchema>;

/** A discovered scope as listed in `Snapshot.scopes[]` and the wire envelope. */
export const ScopeRefSchema = z
  .object({
    provider: ProviderIdSchema,
    externalId: z.string().min(1).describe('Equals Scope.account'),
    name: z.string().optional(),
    platform: z.string().optional(),
    region: z.string().optional(),
  })
  .meta({ id: 'ScopeRef' });
export type ScopeRef = z.infer<typeof ScopeRefSchema>;

const PORT_MAX = 65_535;

export const PlacementSchema = z.object({
  networkId: ResourceIdSchema.optional(),
  subnetId: ResourceIdSchema.optional(),
  zone: z.string().min(1).optional(),
});

export const NetworkFactsSchema = z.object({
  privateIps: z.array(z.string()),
  publicIps: z.array(z.string()),
  dnsNames: z.array(z.string()),
  ports: z.array(z.number().int().min(0).max(PORT_MAX)).optional(),
});

export const SizeSchema = z.object({
  cpu: z.number().nonnegative().optional(),
  memoryMb: z.number().nonnegative().optional(),
  storageGb: z.number().nonnegative().optional(),
});

export const CostSchema = z.object({
  hints: z.record(z.string(), z.union([z.string(), z.number()])),
  monthlyEstimate: z.number().nonnegative().optional(),
  currency: z.enum(['USD', 'EUR']).optional(),
  confidence: z.enum(['live', 'static', 'usage', 'free']).optional(),
});

export const ResourceProvenanceSchema = z.object({
  source: SourceSchema,
  observedAt: TimestampSchema,
  firstSeenAt: TimestampSchema.optional().describe('Server fact; never fabricated by a pusher'),
  lastSeenAt: TimestampSchema.optional().describe('Server fact; never fabricated by a pusher'),
});

/** A normalised resource — the one node type of the graph. */
export const ResourceSchema = z
  .object({
    id: ResourceIdSchema,
    urn: z.string().regex(/^cm:[a-z]+:[^:]+:[^:]+:.+$/).describe('cm:<provider>:<account|clusterUid>:<region|global>:<type>:<local>'),
    nativeId: z.string().min(1).describe('ARN | lower-cased ARM id | GCP full resource name | k8s metadata.uid | tf:<address>'),
    akas: z.array(z.string()).describe('Cross-system aliases: instance id, ENI id, IPs, DNS names, providerID, host.id …'),
    provider: ProviderIdSchema,
    type: z.string().min(1).describe('Provider-native type, verbatim'),
    kind: KindSchema,
    category: CategorySchema,
    service: z.string(),
    name: z.string(),
    scope: ScopeSchema,
    parentId: ResourceIdSchema.nullable().describe('Exactly one parent → a tree'),
    placement: PlacementSchema.optional(),
    state: StateSchema,
    stateRaw: z.string().optional(),
    tags: z.record(z.string(), z.string()),
    createdAt: TimestampSchema.optional(),
    network: NetworkFactsSchema.optional(),
    exposure: ExposureSchema,
    size: SizeSchema.optional(),
    cost: CostSchema.optional(),
    raw: z.unknown().describe('Allowlisted per type, ≤ 32 KB, scrubbed; never env values or user data'),
    rawHash: z.string().regex(SHA256_HEX_PATTERN).describe('sha256 of the canonical JSON of raw'),
    provenance: ResourceProvenanceSchema,
  })
  .meta({ id: 'Resource' });
export type Resource = z.infer<typeof ResourceSchema>;
