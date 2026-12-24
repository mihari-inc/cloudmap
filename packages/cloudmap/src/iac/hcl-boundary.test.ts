// SPDX-License-Identifier: MIT
/**
 * ADR-20, asserted mechanically on the HCL path.
 *
 * `src/blueprint/boundary.test.ts` keeps the blueprint subpath from ever building a
 * `Snapshot`. This is the same guarantee for the other end of the same door: the module
 * that reads Terraform SOURCE. Source code is not an observation — `count`, `for_each`,
 * variables and modules are unresolved until Terraform runs — so a snapshot built from it
 * would assert an existence nobody checked, and would be stamped with `firstSeenAt` /
 * `lastSeenAt` the moment it reached a server. The reader returns ROWS; the caller seeds
 * a blueprint. This test is what keeps it that way when somebody later adds "just a small
 * snapshot for convenience".
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as hcl from './hcl.js';

const WHY = [
  'ADR-20: raw HCL describes an unknown set of resources, so it may only produce a blueprint.',
  'If you need a snapshot from Terraform, import what Terraform resolved:',
  '`terraform show -json <planfile>` (recommended) or a terraform.tfstate.',
].join(' ');

/** Comment-blind: the design has to stay explainable, so only executable code is scanned. */
const strippedCode = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Every way this module could start building, importing or returning a snapshot. */
const FORBIDDEN: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/['"`]cloudmap\.snapshot\/v1['"`]/, 'writes the snapshot schema tag'],
  [/\bSNAPSHOT_SCHEMA\b/, 'uses the snapshot schema constant'],
  [/\btakenAt\s*:/, 'fills a snapshot envelope field (takenAt)'],
  [/\bcoverage\s*:/, 'fills a snapshot envelope field (coverage)'],
  [/\bstats\s*:/, 'fills a snapshot envelope field (stats)'],
  [/from '[^']*model\/snapshot\.js'/, 'imports the snapshot module'],
  [/\b(validateSnapshot|safeValidateSnapshot|computeStats|buildSnapshot|importTfstateV4|importTfShowState|importTfShowPlan)\b/, 'calls a snapshot builder'],
  [/:\s*(Promise<)?(readonly )?(Snapshot|TerraformImport)\b/, 'declares a snapshot-shaped return type'],
  [/\b(toSnapshot|asSnapshot|snapshotFrom|makeSnapshot|publishSnapshot)\b/, 'names an HCL -> Snapshot function'],
]);

/** The files of the HCL read path, in this package. */
const FILES: readonly string[] = Object.freeze(['./hcl.ts']);

const violationsOf = (file: string, source: string): readonly string[] =>
  FORBIDDEN.filter(([pattern]) => pattern.test(strippedCode(source))).map(([, reason]) => `${file} ${reason}`);

describe('the HCL reader constructs no Snapshot', () => {
  it('flags a fabricated offender, so the scan is known to have teeth', () => {
    expect(violationsOf('fabricated.ts', "export const x = async (f) => validateSnapshot({ schema: 'cloudmap.snapshot/v1' });")).toEqual(
      expect.arrayContaining(['fabricated.ts writes the snapshot schema tag', 'fabricated.ts calls a snapshot builder']),
    );
  });

  it('ignores the word in a comment, because the design has to be explainable', () => {
    expect(violationsOf('commented.ts', '/** never builds a Snapshot, unlike buildSnapshot */\nexport const y = 1;')).toEqual([]);
  });

  it('finds nothing in the HCL read path', () => {
    const violations = FILES.flatMap((file) => violationsOf(file, readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')));
    expect(violations, `${WHY}\nOffending: ${violations.join(', ')}`).toEqual([]);
  });

  it('exports no function facing the other way', () => {
    expect(Object.keys(hcl).filter((name) => /snapshot/i.test(name))).toEqual([]);
  });

  it('returns rows, not a document: what importHcl resolves to has no schema field', async () => {
    const read = await hcl.importHcl([{ path: 'main.tf', document: { resource: { aws_vpc: { main: [{ cidr_block: '10.0.0.0/16' }] } } } }]);
    expect(Object.keys(read).sort()).toEqual(['redactions', 'relationships', 'resources', 'unresolved']);
  });
});
