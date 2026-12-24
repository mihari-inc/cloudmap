// SPDX-License-Identifier: MIT

/** JSON Schema export of the blueprint document (`schema/cloudmap.blueprint.v1.json`). */
import { z } from 'zod';

import { BLUEPRINT_SCHEMA, BlueprintSchema, MAX_BLUEPRINT_RESOURCES } from './schema.js';

/** File name of the committed JSON Schema inside `schema/`. */
export const BLUEPRINT_JSON_SCHEMA_FILE = 'cloudmap.blueprint.v1.json';

/** `$id` of the published schema. */
export const BLUEPRINT_JSON_SCHEMA_ID =
  'https://raw.githubusercontent.com/mihari-inc/cloudmap/main/packages/cloudmap/schema/cloudmap.blueprint.v1.json';

const HEADER = [
  'DO NOT EDIT — generated from the zod model in packages/cloudmap/src/blueprint by scripts/gen-schema.mts',
  '(`pnpm --filter @mihari/cloudmap run gen:schema`); CI fails when this file drifts from the model.',
  `Breaking-change policy: ${BLUEPRINT_SCHEMA} is frozen and additive-only, exactly like the snapshot schema.`,
  'New OPTIONAL fields may be added in a minor release; renaming or removing a field, changing a type or tightening',
  'an enum requires a new schema id (cloudmap.blueprint/v2) in a new file next to this one.',
  'A blueprint is AUTHORED, never observed: it carries its own geometry, every resource has a box, and nothing',
  'turns one back into an observed snapshot (ADR-15). Resource and Relationship are the model definitions,',
  `reused verbatim. A document holds at most ${MAX_BLUEPRINT_RESOURCES} resources.`,
].join(' ');

/** Builds the JSON Schema (draft 2020-12) of a `cloudmap.blueprint/v1` document from the zod model. */
export const buildBlueprintJsonSchema = (): Record<string, unknown> => {
  const generated = z.toJSONSchema(BlueprintSchema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' });
  const { $schema, ...rest } = generated as Record<string, unknown> & { $schema?: string };
  return {
    $comment: HEADER,
    $schema: $schema ?? 'https://json-schema.org/draft/2020-12/schema',
    $id: BLUEPRINT_JSON_SCHEMA_ID,
    ...rest,
  };
};

/** The exact text written to `schema/cloudmap.blueprint.v1.json` (2-space JSON, trailing newline). */
export const renderBlueprintJsonSchema = (): string => `${JSON.stringify(buildBlueprintJsonSchema(), null, 2)}\n`;
