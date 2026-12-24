// SPDX-License-Identifier: MIT

/** JSON Schema export of the wire bodies (`schema/cloudmap.protocol.v1.json`). */
import { z } from 'zod';

import { ConfigResponseSchema, ErrorBodySchema, ScopeStatusSchema } from './config.js';
import { EnvelopeSchema, HeartbeatSchema, HelloSchema, MessageKindSchema, RotateKeySchema } from './envelope.js';
import { PROTOCOL_DOMAIN } from './sign.js';

/** File name of the committed JSON Schema inside `schema/`. */
export const PROTOCOL_JSON_SCHEMA_FILE = 'cloudmap.protocol.v1.json';

/** `$id` of the published schema. */
export const PROTOCOL_JSON_SCHEMA_ID =
  'https://raw.githubusercontent.com/mihari-inc/cloudmap/main/packages/cloudmap/schema/cloudmap.protocol.v1.json';

const HEADER = [
  'DO NOT EDIT — generated from the zod schemas in packages/cloudmap/src/protocol by scripts/gen-schema.mts',
  '(`pnpm --filter @mihari/cloudmap run gen:schema`); CI fails when this file drifts.',
  `Every body of the ${PROTOCOL_DOMAIN} wire contract (docs/protocol/snapshot-v1.md): the gzip Envelope of`,
  'snapshot/delta/declared messages, the plain ≤ 4 KB control messages Hello/Heartbeat/RotateKey, the ConfigResponse',
  'and the ErrorBody. $defs also carries MessageKind (X-Cloudmap-Kind header) and ScopeStatus. Same policy as the',
  'snapshot schema: additive-only; a breaking change is cloudmap.snapshot/v2 in a new file.',
].join(' ');

/** Every wire body, as one union (each member is a named `$defs` entry). */
export const ProtocolBodySchema = z
  .union([EnvelopeSchema, HelloSchema, HeartbeatSchema, RotateKeySchema, ConfigResponseSchema, ErrorBodySchema])
  .meta({ title: 'cloudmap protocol v1 wire bodies', description: 'One of the request or response bodies of the wire contract' });

const toJson = (schema: z.ZodType): Record<string, unknown> =>
  z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;

const withoutSchemaKey = (schema: Record<string, unknown>): Record<string, unknown> => {
  const { $schema: _dropped, ...rest } = schema;
  return rest;
};

/** Builds the JSON Schema (draft 2020-12) of the wire bodies, header enums included in `$defs`. */
export const buildProtocolJsonSchema = (): Record<string, unknown> => {
  const generated = toJson(ProtocolBodySchema);
  const defs = (generated['$defs'] ?? {}) as Record<string, unknown>;
  const { $defs: _defs, ...rest } = withoutSchemaKey(generated);
  return {
    $comment: HEADER,
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: PROTOCOL_JSON_SCHEMA_ID,
    ...rest,
    $defs: {
      ...defs,
      MessageKind: withoutSchemaKey(toJson(MessageKindSchema)),
      ScopeStatus: withoutSchemaKey(toJson(ScopeStatusSchema)),
    },
  };
};

/** The exact text written to `schema/cloudmap.protocol.v1.json` (2-space JSON, trailing newline). */
export const renderProtocolJsonSchema = (): string => `${JSON.stringify(buildProtocolJsonSchema(), null, 2)}\n`;
