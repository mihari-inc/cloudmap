// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ResourceSchema } from '../model/resource.js';
import { RelationshipSchema } from '../model/relationship.js';
import { BLUEPRINT_SCHEMA, BlueprintSchema, MAX_BLUEPRINT_RESOURCES, AnnotationSchema, BoxSchema, SEED_KINDS } from './schema.js';
import { makeBlueprint, makeBox, bpId } from './testing.js';

const source = readFileSync(fileURLToPath(new URL('./schema.ts', import.meta.url)), 'utf8');

describe('the cloudmap.blueprint/v1 document', () => {
  it('carries its own schema tag, distinct from the snapshot one', () => {
    expect(BLUEPRINT_SCHEMA).toBe('cloudmap.blueprint/v1');
    expect(BLUEPRINT_SCHEMA).not.toBe('cloudmap.snapshot/v1');
  });

  it('parses a document that stores its own geometry', () => {
    const doc = makeBlueprint();
    expect(BlueprintSchema.parse(doc)).toEqual(doc);
  });

  it('names the five one-way seed sources', () => {
    expect([...SEED_KINDS]).toEqual(['blank', 'snapshot', 'tfstate', 'tf-plan', 'hcl']);
  });

  it('caps a document at 2000 resources so an authored canvas stays hand-sized', () => {
    expect(MAX_BLUEPRINT_RESOURCES).toBe(2_000);
    const resources = Array.from({ length: MAX_BLUEPRINT_RESOURCES + 1 }, (_, i) => i);
    const result = BlueprintSchema.safeParse({ ...makeBlueprint(), resources });
    expect(result.success).toBe(false);
  });
});

describe('Resource and Relationship are reused verbatim from the model', () => {
  it('holds the very same schema objects, not a fork', () => {
    expect(BlueprintSchema.shape.resources.element).toBe(ResourceSchema);
    expect(BlueprintSchema.shape.relationships.element).toBe(RelationshipSchema);
  });

  it('is not relaxed: a resource missing an observed field is still refused', () => {
    const doc = makeBlueprint();
    const [first] = doc.resources;
    const { rawHash: _dropped, ...withoutRawHash } = first ?? {};
    expect(BlueprintSchema.safeParse({ ...doc, resources: [withoutRawHash] }).success).toBe(false);
  });

  it('never weakens the model schemas with omit/partial/extend/pick', () => {
    expect(source).toMatch(/import \{[^}]*ResourceSchema[^}]*\} from '\.\.\/model\/resource\.js'/s);
    expect(source).not.toMatch(/(Resource|Relationship)Schema\s*\.\s*(omit|partial|extend|pick|catchall|loose)\b/);
  });
});

describe('Annotation is the only new shape', () => {
  it('accepts a note, a frame and an arrow', () => {
    expect(AnnotationSchema.parse({ kind: 'note', id: 'n1', text: 'why this exists', x: 0, y: 0, w: 120, h: 60 }).kind).toBe('note');
    expect(AnnotationSchema.parse({ kind: 'frame', id: 'f1', label: 'phase 2', x: 0, y: 0, w: 400, h: 300 }).kind).toBe('frame');
    expect(AnnotationSchema.parse({ kind: 'arrow', id: 'a1', from: { x: 0, y: 0 }, to: { x: 10, y: 10 } }).kind).toBe('arrow');
  });

  it('refuses a fourth kind and refuses stray keys', () => {
    expect(AnnotationSchema.safeParse({ kind: 'sticker', id: 's1', x: 0, y: 0, w: 1, h: 1 }).success).toBe(false);
    expect(AnnotationSchema.safeParse({ kind: 'note', id: 'n1', text: '', x: 0, y: 0, w: 1, h: 1, resourceId: bpId('a') }).success).toBe(false);
  });
});

describe('geometry boxes', () => {
  it('requires a positive width and height', () => {
    expect(BoxSchema.parse(makeBox())).toEqual(makeBox());
    expect(BoxSchema.safeParse({ x: 0, y: 0, w: 0, h: 10 }).success).toBe(false);
    expect(BoxSchema.safeParse({ x: 0, y: 0, w: 10, h: -1 }).success).toBe(false);
    expect(BoxSchema.safeParse({ x: Number.NaN, y: 0, w: 10, h: 10 }).success).toBe(false);
  });

  it('is keyed by engine resource ids', () => {
    expect(BlueprintSchema.safeParse({ ...makeBlueprint(), geometry: { 'not-an-id': makeBox() } }).success).toBe(false);
  });
});
