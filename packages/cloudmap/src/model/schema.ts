// SPDX-License-Identifier: MIT

/** JSON Schema export of the snapshot model (`schema/cloudmap.snapshot.v1.json`). */
import { z } from 'zod';

import { SNAPSHOT_SCHEMA, SnapshotSchema } from './snapshot.js';

/** File name of the committed JSON Schema inside `schema/`. */
export const SNAPSHOT_JSON_SCHEMA_FILE = 'cloudmap.snapshot.v1.json';

/** `$id` of the published schema. */
export const SNAPSHOT_JSON_SCHEMA_ID =
  'https://raw.githubusercontent.com/mihari-inc/cloudmap/main/packages/cloudmap/schema/cloudmap.snapshot.v1.json';

const HEADER = [
  'DO NOT EDIT — generated from the zod model in packages/cloudmap/src/model by scripts/gen-schema.mts',
  '(`pnpm --filter @mihari/cloudmap run gen:schema`); CI fails when this file drifts from the model.',
  `Breaking-change policy: ${SNAPSHOT_SCHEMA} is frozen and additive-only. New OPTIONAL fields may be added`,
  'in a minor release; renaming or removing a field, changing a type, tightening an enum or changing the',
  'resource id recipe (sha256 → base32, 26 chars) requires a new schema id (cloudmap.snapshot/v2) and a new file.',
  'Servers accept v1 and v2 side by side for a 12-month deprecation window; the `schema` field is mandatory.',
  'Open unions (kind, category, relationship type, group key) are plain strings here on purpose.',
].join(' ');

/** Builds the JSON Schema (draft 2020-12) of a `cloudmap.snapshot/v1` body from the zod model. */
export const buildSnapshotJsonSchema = (): Record<string, unknown> => {
  const generated = z.toJSONSchema(SnapshotSchema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' });
  const { $schema, ...rest } = generated as Record<string, unknown> & { $schema?: string };
  return {
    $comment: HEADER,
    $schema: $schema ?? 'https://json-schema.org/draft/2020-12/schema',
    $id: SNAPSHOT_JSON_SCHEMA_ID,
    ...rest,
  };
};

/** The exact text written to `schema/cloudmap.snapshot.v1.json` (2-space JSON, trailing newline). */
export const renderSnapshotJsonSchema = (): string => `${JSON.stringify(buildSnapshotJsonSchema(), null, 2)}\n`;
