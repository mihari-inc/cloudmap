// SPDX-License-Identifier: MIT

/** Zod schema and inferred type of a typed edge between two resources. */
import { z } from 'zod';

import { ResourceIdSchema, SourceSchema, TimestampSchema } from './resource.js';

/** Documented relationship types (open union — see {@link RelType}). */
export const KNOWN_REL_TYPES = Object.freeze([
  'contains',
  'attached_to',
  'member_of',
  'runs_on',
  'routes_to',
  'secured_by',
  'depends_on',
  'exposes',
  'peers_with',
  'represents',
] as const);
export type KnownRelType = (typeof KNOWN_REL_TYPES)[number];

/**
 * Types whose two ends mean the same thing either way round. A diagram draws one
 * connector for the pair, not one per direction: two peering VPCs are peered,
 * and the reverse edge only adds a second route around the container.
 */
export const SYMMETRIC_REL_TYPES: ReadonlySet<string> = Object.freeze(new Set<string>(['peers_with']));

/**
 * Types that say nothing more than "inside": when the two endpoints are drawn one
 * inside the other, the nesting already carries them and the connector is dropped
 * (ELK has no geometry for an edge between a node and the box containing it).
 */
export const CONTAINMENT_REL_TYPES: ReadonlySet<string> = Object.freeze(new Set<string>(['member_of', 'runs_on', 'contains']));

/** Open union: a documented relationship type or any future value. */
export type RelType = KnownRelType | (string & {});

export const RelTypeSchema: z.ZodType<RelType, string> = z
  .string()
  .min(1)
  .regex(/^[^|]+$/)
  .describe(`Open union. Documented types: ${KNOWN_REL_TYPES.join(', ')}.`);

/** How sure the producer is; semantics frozen in v1. */
export const CONFIDENCES = Object.freeze(['authoritative', 'inferred', 'declared'] as const);
export const ConfidenceSchema = z.enum(CONFIDENCES);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const RelationshipAttrsSchema = z.object({
  port: z.number().int().min(0).max(65_535).optional(),
  protocol: z.string().optional(),
  path: z.string().optional(),
  rule: z.string().optional(),
});

export const RelationshipProvenanceSchema = z.object({
  observedAt: TimestampSchema,
  firstSeenAt: TimestampSchema.optional(),
  lastSeenAt: TimestampSchema.optional(),
});

/** `${type}|${from}|${to}` — the stable key of an edge. */
export const relationshipKey = (type: RelType, from: string, to: string): string => `${type}|${from}|${to}`;

/** A typed edge. `contains` edges are derived from `parentId`, never stored twice. */
export const RelationshipSchema = z
  .object({
    key: z.string().describe('`${type}|${from}|${to}`'),
    type: RelTypeSchema,
    from: ResourceIdSchema,
    to: ResourceIdSchema,
    confidence: ConfidenceSchema,
    source: SourceSchema,
    attrs: RelationshipAttrsSchema.optional(),
    provenance: RelationshipProvenanceSchema.optional().describe('Optional on the wire; never hashed'),
  })
  .refine((rel) => rel.key === relationshipKey(rel.type, rel.from, rel.to), {
    message: 'key must equal `${type}|${from}|${to}`',
    path: ['key'],
  })
  .meta({ id: 'Relationship' });
export type Relationship = z.infer<typeof RelationshipSchema>;
