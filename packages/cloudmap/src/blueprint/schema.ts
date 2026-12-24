// SPDX-License-Identifier: MIT

/**
 * The `cloudmap.blueprint/v1` document: a blank-canvas design, self-contained.
 *
 * A `Snapshot` is an OBSERVATION — an agent discovered an estate and signed what it
 * saw, and every box on the drawing is computed from that. A `Blueprint` is the other
 * half of the design (ADR-15): a document a human AUTHORED, which no agent ever
 * observed, which nothing pushes and nothing signs, and which therefore has to carry
 * its own geometry because there is no observation behind it to lay out.
 *
 * THE TWO ARE NOT INTERCHANGEABLE, AND THE TYPES SAY SO. `./manual` annotates an
 * observation; a blueprint replaces one. Neither ever produces a `Snapshot`: seeding
 * is ONE-WAY (see `seed.ts`), and `blueprint.test.ts`'s boundary test asserts that no
 * code path here constructs a snapshot-shaped object.
 *
 * WHAT IS REUSED, VERBATIM. `ResourceSchema` and `RelationshipSchema` come from
 * `../model/` unchanged — not picked, not partialed, not extended. A drawn resource is
 * structurally a resource, which is the whole reason containment, the resource index,
 * the filter grammar, Group By, layout, the SVG writer, the icon chain and the type
 * registry all run on a blueprint with NO new code: every one of them is typed on
 * `Resource`. Relaxing either schema here would buy a slightly easier authoring form
 * and cost that property, so the stricter shape stands and `seed.ts` fills the
 * observed-looking fields honestly (`provenance.source: 'manual'`).
 *
 * WHAT IS NEW. Exactly one shape: {@link Annotation} — a note, a frame or an arrow.
 * Those are the marks a designer makes that are NOT claims about infrastructure, so
 * they are deliberately not resources and never reach the graph modules.
 */
import { z } from 'zod';

import { SHA256_HEX_PATTERN } from '../model/ids.js';
import { RelationshipSchema } from '../model/relationship.js';
import { ResourceIdSchema, ResourceSchema, TimestampSchema } from '../model/resource.js';
import { PROJECTIONS } from '../model/view.js';

/** Identifier of the frozen, additive-only document schema. */
export const BLUEPRINT_SCHEMA = 'cloudmap.blueprint/v1' as const;
export type BlueprintSchemaId = typeof BLUEPRINT_SCHEMA;

/**
 * Hard ceiling on the resources one document may hold. A blueprint is drawn by hand,
 * one box at a time; past a couple of thousand boxes the artefact is no longer an
 * authored design but an undiscovered estate, and the honest answer is to run
 * discovery and annotate the observation with `./manual` instead of drawing it.
 */
export const MAX_BLUEPRINT_RESOURCES = 2_000;

/** Where a document may be seeded FROM. One way only: nothing here ever seeds a snapshot. */
export const SEED_KINDS = Object.freeze(['blank', 'snapshot', 'tfstate', 'tf-plan', 'hcl'] as const);
export type SeedKind = (typeof SEED_KINDS)[number];
export const SeedKindSchema = z.enum(SEED_KINDS);

/** A point on the canvas. */
export const PointSchema = z.strictObject({ x: z.number().finite(), y: z.number().finite() }).meta({ id: 'BlueprintPoint' });
export type Point = z.infer<typeof PointSchema>;

/**
 * The box of one resource. Coordinates are in the engine's own frame — relative to the
 * parent box, absolute for a root — so a box that came out of `layout()` can be stored
 * as it is and handed back to the renderer without a conversion in between.
 */
export const BoxSchema = z
  .strictObject({ x: z.number().finite(), y: z.number().finite(), w: z.number().finite().positive(), h: z.number().finite().positive() })
  .meta({ id: 'BlueprintBox' });
export type Box = z.infer<typeof BoxSchema>;

/**
 * `resourceId → box`, TOTAL over `resources` (validate.ts enforces both directions).
 * Totality is the point: a blueprint has no observation to lay out, so there is nothing
 * for a layout pass to compute and ELK has no work to do after seeding.
 */
export const GeometrySchema = z.record(ResourceIdSchema, BoxSchema);
export type Geometry = z.infer<typeof GeometrySchema>;

const ANNOTATION_ID = z.string().min(1).max(128);
const COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('Opaque sRGB hex; a viewer maps it into its own theme');

/** Free text placed on the canvas. Explains WHY something is drawn; asserts nothing about an estate. */
export const NoteAnnotationSchema = z.strictObject({
  kind: z.literal('note'),
  id: ANNOTATION_ID,
  text: z.string().max(8_000),
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
  color: COLOR.optional(),
});

/** A labelled rectangle grouping part of the drawing visually. Not a container: it never becomes a `parentId`. */
export const FrameAnnotationSchema = z.strictObject({
  kind: z.literal('frame'),
  id: ANNOTATION_ID,
  label: z.string().min(1).max(256),
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
  color: COLOR.optional(),
});

/**
 * A free arrow between two points. Deliberately NOT anchored to resource ids: an arrow
 * that means "this talks to that" is a `Relationship`, and giving the annotation the
 * same power would create a second, untyped edge model the graph modules cannot read.
 */
export const ArrowAnnotationSchema = z.strictObject({
  kind: z.literal('arrow'),
  id: ANNOTATION_ID,
  from: PointSchema,
  to: PointSchema,
  label: z.string().max(256).optional(),
  color: COLOR.optional(),
});

/** The one shape this subpath adds to the model. */
export const AnnotationSchema = z
  .discriminatedUnion('kind', [NoteAnnotationSchema, FrameAnnotationSchema, ArrowAnnotationSchema])
  .meta({ id: 'Annotation' });
export type Annotation = z.infer<typeof AnnotationSchema>;

/** The annotation kinds, in declaration order. */
export const ANNOTATION_KINDS = Object.freeze(['note', 'frame', 'arrow'] as const);
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

/**
 * A named thing the author took for granted. Kept beside the drawing and never merged
 * into `Resource.cost`, which stays a field only an observation may fill.
 */
export const AssumptionSchema = z
  .strictObject({
    id: z.string().min(1).max(128),
    label: z.string().min(1).max(256),
    value: z.string().max(2_000),
    resourceId: ResourceIdSchema.optional(),
    monthlyEstimate: z.number().nonnegative().optional(),
    currency: z.enum(['USD', 'EUR']).optional(),
  })
  .meta({ id: 'BlueprintAssumption' });
export type Assumption = z.infer<typeof AssumptionSchema>;

/**
 * Provenance of the seed, INFORMATIONAL ONLY. It records what the author started from;
 * it is not a link, nothing reads it to fetch anything, and re-running discovery never
 * flows back into the document. A blueprint whose `seededFrom` snapshot has since
 * changed is not stale — it is a design, and designs do not drift.
 */
export const SeededFromSchema = z
  .strictObject({
    from: SeedKindSchema,
    ref: z.string().max(512).optional().describe('Snapshot content hash, tfstate serial+lineage, plan id — free text'),
    at: TimestampSchema,
  })
  .meta({ id: 'BlueprintSeededFrom' });
export type SeededFrom = z.infer<typeof SeededFromSchema>;

/** Shape of a document slug: lower-case, dash-separated. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A self-contained authored document: its own resources, its own edges, its own geometry. */
export const BlueprintSchema = z
  .object({
    schema: z.literal(BLUEPRINT_SCHEMA),
    id: z.string().regex(SHA256_HEX_PATTERN).describe('=== blueprintId(doc); content-derived over everything but this field'),
    name: z.string().min(1).max(256),
    slug: z.string().min(1).max(64).regex(SLUG_PATTERN),
    version: z.number().int().min(1).describe('Document revision; every op in ops.ts returns the next one'),
    seededFrom: SeededFromSchema.optional(),
    resources: z.array(ResourceSchema).max(MAX_BLUEPRINT_RESOURCES),
    relationships: z.array(RelationshipSchema),
    geometry: GeometrySchema,
    annotations: z.array(AnnotationSchema),
    assumptions: z.array(AssumptionSchema).optional(),
    theme: z.enum(['dark', 'light']).optional(),
    projection: z.enum(PROJECTIONS).optional(),
  })
  .meta({ title: 'cloudmap blueprint v1', description: 'A self-contained authored design that stores its own geometry' });
export type Blueprint = z.infer<typeof BlueprintSchema>;

/** A document before its content hash is stamped on it (see identity.ts). */
export type BlueprintContent = Omit<Blueprint, 'id'> & { readonly id?: string };

/** `name` → `slug`; empty input yields `untitled`, so the result always satisfies {@link SLUG_PATTERN}. */
export const slugify = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug === '' ? 'untitled' : slug;
};
