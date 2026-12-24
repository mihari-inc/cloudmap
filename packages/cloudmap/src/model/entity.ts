// SPDX-License-Identifier: MIT

/** Telemetry entities (OpenTelemetry-shaped) and their links to resources. */
import { z } from 'zod';

import type { Confidence } from './relationship.js';
import { ResourceIdSchema } from './resource.js';

export const ENTITY_TYPES = Object.freeze([
  'service',
  'service.instance',
  'host',
  'container',
  'k8s.cluster',
  'k8s.namespace',
  'k8s.node',
  'k8s.pod',
  'cloud.account',
] as const);
export const EntityTypeSchema = z.enum(ENTITY_TYPES);
export type EntityType = z.infer<typeof EntityTypeSchema>;

/** An observed telemetry entity: identifying attributes plus optional descriptive ones. */
export const EntitySchema = z
  .object({
    type: EntityTypeSchema,
    identifying: z.record(z.string(), z.string()),
    descriptive: z.record(z.string(), z.string()).optional(),
  })
  .meta({ id: 'Entity' });
export type Entity = z.infer<typeof EntitySchema>;

/** A host-supplied link that wins over every inferred rule (confidence `declared`). */
export const ExplicitLinkSchema = z
  .object({
    entityType: EntityTypeSchema,
    identifying: z.record(z.string(), z.string()),
    resourceId: ResourceIdSchema,
  })
  .meta({ id: 'ExplicitLink' });
export type ExplicitLink = z.infer<typeof ExplicitLinkSchema>;

/** One result of `linkEntity()`. */
export interface EntityLink {
  readonly resourceId: string;
  readonly confidence: Confidence;
  /** Name of the rule that produced the link (`explicit`, `cloud.resource_id`, `host.id`, …). */
  readonly rule: string;
}
