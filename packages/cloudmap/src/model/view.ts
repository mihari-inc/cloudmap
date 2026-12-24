// SPDX-License-Identifier: MIT

/** View (blueprint) and Overlay shapes. Layout output is kept OUT of the graph. */
import { z } from 'zod';

import type { Kind } from './kinds.js';
import { ConfidenceSchema } from './relationship.js';
import { KindSchema } from './resource.js';

/** Documented Group By keys (open union — see {@link GroupKey}); `tag:<key>` is always valid. */
export const KNOWN_GROUP_KEYS = Object.freeze([
  'account',
  'region',
  'resource_group',
  'project',
  'folder',
  'vpc',
  'subnet',
  'zone',
  'security_group',
  'network_acl',
  'namespace',
  'module',
  'identity',
] as const);
export type KnownGroupKey = (typeof KNOWN_GROUP_KEYS)[number] | `tag:${string}`;

/** Open union: a documented key, `tag:<k>` or any future key. */
export type GroupKey = KnownGroupKey | (string & {});

export const GroupKeySchema: z.ZodType<GroupKey, string> = z
  .string()
  .min(1)
  .describe(`Open union. Documented keys: ${KNOWN_GROUP_KEYS.join(', ')}, tag:<key>.`);

export const PROJECTIONS = Object.freeze(['2d', 'iso'] as const);
export type Projection = (typeof PROJECTIONS)[number];

/** Kinds hidden by the default Infrastructure preset. */
export const INFRASTRUCTURE_PRESET_EXCLUDED_KINDS: readonly Kind[] = Object.freeze([
  'volume',
  'nat_gateway',
  'internet_gateway',
  'vpn_gateway',
  'customer_gateway',
]);

/** A saved way of looking at a snapshot: filter, grouping, projection, exclusions. */
export const ViewSchema = z
  .object({
    name: z.string(),
    filter: z.string().describe('Boolean grammar: type=ec2 AND (env=prod OR env=staging), NOT, tag:k=v'),
    groupBy: z.array(GroupKeySchema).describe('Ordered; first key = outermost grouping'),
    projection: z.enum(PROJECTIONS),
    excludedKinds: z.array(KindSchema),
    overlay: z.string().optional(),
    theme: z.enum(['dark', 'light']).optional(),
  })
  .meta({ id: 'View' });
export type View = z.infer<typeof ViewSchema>;

export const SEVERITIES = Object.freeze(['ok', 'degraded', 'down', 'info'] as const);
export const SeveritySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof SeveritySchema>;

export const NODE_STATUSES = Object.freeze(['ok', 'degraded', 'down'] as const);
export const NodeStatusSchema = z.enum(NODE_STATUSES);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

/** A small marker on a node; counts live inside badges. */
export const BadgeSchema = z
  .object({
    kind: z.string(),
    label: z.string().optional(),
    count: z.number().int().nonnegative().optional(),
    severity: SeveritySchema.optional(),
    source: z.string().optional(),
    confidence: ConfidenceSchema.optional(),
    href: z.string().optional().describe('Built by the host from ids; viewers allowlist same-origin paths and fragments'),
  })
  .meta({ id: 'Badge' });
export type Badge = z.infer<typeof BadgeSchema>;

/** A labelled pin attached to a node. */
export const PinSchema = z
  .object({
    kind: z.string(),
    label: z.string(),
    severity: SeveritySchema.optional(),
    source: z.string().optional(),
    href: z.string().optional(),
  })
  .meta({ id: 'Pin' });
export type Pin = z.infer<typeof PinSchema>;

/** The only overlay shape: what a host says about one resource. */
export const OverlayCellSchema = z
  .object({
    badges: z.array(BadgeSchema),
    status: NodeStatusSchema.optional(),
    pins: z.array(PinSchema).optional(),
    arcs: z
      .array(
        z.object({
          to: z.string(),
          kind: z.string(),
          weight: z.number().optional(),
          source: z.string().optional(),
          confidence: ConfidenceSchema.optional(),
        }),
      )
      .optional()
      .describe('Host-computed links from this resource; source and confidence let an inspector explain the link'),
    facts: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        source: z.string(),
        confidence: ConfidenceSchema,
        href: z.string().optional(),
      }),
    ),
  })
  .meta({ id: 'OverlayCell' });
export type OverlayCell = z.infer<typeof OverlayCellSchema>;

/** Host-computed overlay keyed by resource id, applied by the viewer. */
export const OverlaySchema = z
  .object({
    kind: z.string(),
    window: z.string().optional(),
    cells: z.record(z.string(), OverlayCellSchema),
  })
  .meta({ id: 'Overlay' });
export type Overlay = z.infer<typeof OverlaySchema>;
