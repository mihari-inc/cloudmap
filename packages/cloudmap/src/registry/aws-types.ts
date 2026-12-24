// SPDX-License-Identifier: MIT

/** Typed view over the generated `aws-types.json` (see `scripts/gen-aws-types.mts`). */
import type { TypeEntry } from './types.js';
import generated from './aws-types.json' with { type: 'json' };

interface GeneratedRow {
  readonly type: string;
  readonly service: string;
  readonly kind: string;
  readonly category: string;
  readonly global?: boolean;
  readonly arnTemplate?: string;
}

interface GeneratedFile {
  readonly $comment: string;
  readonly generator: { readonly script: string; readonly version: string; readonly source: string; readonly sourceVersion: string };
  readonly count: number;
  readonly types: readonly GeneratedRow[];
}

const file: GeneratedFile = generated;

/** Provenance of the generated registry. */
export const AWS_TYPES_GENERATOR = Object.freeze({ ...file.generator });

const toEntry = (row: GeneratedRow): TypeEntry =>
  Object.freeze({
    provider: 'aws',
    type: row.type,
    kind: row.kind,
    category: row.category,
    service: row.service,
    ...(row.global === undefined ? {} : { global: row.global }),
    ...(row.arnTemplate === undefined ? {} : { arnTemplate: row.arnTemplate }),
  });

/** Every CloudFormation resource type known to the bundled AWS spec, mapped onto the taxonomy. */
export const AWS_TYPES: readonly TypeEntry[] = Object.freeze(file.types.map(toEntry));

/** Synthetic AWS types the providers emit without a CloudFormation counterpart. */
export const AWS_SYNTHETIC_TYPES: readonly TypeEntry[] = Object.freeze([
  Object.freeze({ provider: 'aws', type: 'cm::Region', kind: 'region', category: 'management', service: 'cm', icon: 'lu:globe' } as const),
]);
