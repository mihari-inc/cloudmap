// SPDX-License-Identifier: MIT
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { SNAPSHOT_JSON_SCHEMA_FILE, buildSnapshotJsonSchema, renderSnapshotJsonSchema } from './schema.js';

const schemaPath = fileURLToPath(new URL(`../../schema/${SNAPSHOT_JSON_SCHEMA_FILE}`, import.meta.url));
const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));

describe('schema/cloudmap.snapshot.v1.json', () => {
  it('is exactly the schema generated from the zod model (run `pnpm schema` when this fails)', () => {
    expect(readFileSync(schemaPath, 'utf8')).toBe(renderSnapshotJsonSchema());
  });

  it('documents the breaking-change policy in its header', () => {
    const schema = buildSnapshotJsonSchema();
    const comment = String(schema['$comment']);
    expect(Object.keys(schema)[0]).toBe('$comment');
    expect(comment).toMatch(/DO NOT EDIT/);
    expect(comment).toMatch(/additive/i);
    expect(comment).toMatch(/v2/);
    expect(schema['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(typeof schema['$id']).toBe('string');
  });

  it('pins the schema field to cloudmap.snapshot/v1 and keeps open unions as plain strings', () => {
    const schema = buildSnapshotJsonSchema() as { properties: Record<string, Record<string, unknown>>; $defs?: Record<string, unknown> };
    expect(schema.properties['schema']).toMatchObject({ const: 'cloudmap.snapshot/v1' });
    const text = JSON.stringify(schema);
    expect(text).toContain('"date-time"');
    expect(text).not.toContain('"instance","instance_group"'); // kind is an open union, never a closed enum
  });

  it('accepts every fixture through a generic JSON-Schema-shaped check of required top-level keys', () => {
    const schema = buildSnapshotJsonSchema() as { required: string[] };
    for (const file of readdirSync(fixturesDir).filter((f) => f.endsWith('.json'))) {
      const data = JSON.parse(readFileSync(`${fixturesDir}${file}`, 'utf8')) as Record<string, unknown>;
      for (const key of schema.required) expect(data).toHaveProperty(key);
    }
  });
});
