// SPDX-License-Identifier: MIT
/**
 * Writes `schema/cloudmap.snapshot.v1.json` from the zod model
 * (`src/model/schema.ts`). Run with `pnpm --filter @mihari/cloudmap run gen:schema`;
 * `schema.spec.ts` and the CI `schema` job fail when the committed file drifts.
 *
 * Breaking-change policy (also carried in the file's `$comment`): `cloudmap.snapshot/v1`
 * is additive-only — new optional fields only; renames, removals, type changes or a
 * new id recipe mean `cloudmap.snapshot/v2` in a NEW file next to this one.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { BLUEPRINT_JSON_SCHEMA_FILE, renderBlueprintJsonSchema } from '../src/blueprint/json-schema.js';
import { SNAPSHOT_JSON_SCHEMA_FILE, renderSnapshotJsonSchema } from '../src/model/schema.js';
import { PROTOCOL_JSON_SCHEMA_FILE, renderProtocolJsonSchema } from '../src/protocol/schema.js';

const output = new URL(`../schema/${SNAPSHOT_JSON_SCHEMA_FILE}`, import.meta.url);
writeFileSync(output, renderSnapshotJsonSchema());
console.log(`wrote ${fileURLToPath(output)}`);

/** Wire bodies (envelope, control messages, config response, error body) — `src/protocol/schema.ts`. */
const protocolOutput = new URL(`../schema/${PROTOCOL_JSON_SCHEMA_FILE}`, import.meta.url);
writeFileSync(protocolOutput, renderProtocolJsonSchema());
console.log(`wrote ${fileURLToPath(protocolOutput)}`);

/** The authored document (`src/blueprint/json-schema.ts`); one way only — nothing here reads a blueprint back into a snapshot. */
const blueprintOutput = new URL(`../schema/${BLUEPRINT_JSON_SCHEMA_FILE}`, import.meta.url);
writeFileSync(blueprintOutput, renderBlueprintJsonSchema());
console.log(`wrote ${fileURLToPath(blueprintOutput)}`);
