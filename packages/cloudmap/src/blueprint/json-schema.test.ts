// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { MAX_BLUEPRINT_RESOURCES } from './schema.js';
import { BLUEPRINT_JSON_SCHEMA_FILE, buildBlueprintJsonSchema, renderBlueprintJsonSchema } from './json-schema.js';

const schemaPath = fileURLToPath(new URL(`../../schema/${BLUEPRINT_JSON_SCHEMA_FILE}`, import.meta.url));

describe('schema/cloudmap.blueprint.v1.json', () => {
  it('is generated, not hand-written: the committed file equals the generator output', () => {
    expect(readFileSync(schemaPath, 'utf8')).toBe(renderBlueprintJsonSchema());
  });

  it('goes out through the same route as the snapshot schema', () => {
    const generator = readFileSync(fileURLToPath(new URL('../../scripts/gen-schema.mts', import.meta.url)), 'utf8');
    expect(generator).toContain('renderBlueprintJsonSchema');
    expect(generator).toContain('BLUEPRINT_JSON_SCHEMA_FILE');
  });

  it('documents the breaking-change policy in its header', () => {
    const schema = buildBlueprintJsonSchema();
    const comment = String(schema['$comment']);
    expect(Object.keys(schema)[0]).toBe('$comment');
    expect(comment).toMatch(/DO NOT EDIT/);
    expect(comment).toMatch(/additive/i);
    expect(comment).toMatch(/v2/);
    expect(schema['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(typeof schema['$id']).toBe('string');
  });

  it('pins the schema field and carries the 2000-resource cap as maxItems', () => {
    const schema = buildBlueprintJsonSchema() as { properties: Record<string, Record<string, unknown>> };
    expect(schema.properties['schema']).toMatchObject({ const: 'cloudmap.blueprint/v1' });
    expect(schema.properties['resources']).toMatchObject({ maxItems: MAX_BLUEPRINT_RESOURCES });
  });

  it('carries the model Resource and Relationship definitions, not a forked pair', () => {
    const schema = buildBlueprintJsonSchema() as { $defs?: Record<string, unknown> };
    expect(Object.keys(schema.$defs ?? {})).toEqual(expect.arrayContaining(['Resource', 'Relationship', 'Annotation']));
  });
});
