// SPDX-License-Identifier: MIT
/**
 * The CLI half of the ADR-20 boundary: `import hcl` writes a blueprint and nothing else.
 *
 * The engine-side twin of this scan is `packages/cloudmap/src/iac/hcl-boundary.test.ts`.
 * Both exist because the tempting change is small and local — "it already has the rows,
 * just wrap them in a snapshot" — and the cost is not: an authored guess would enter the
 * system through the door observations use.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const WHY = 'ADR-20: raw .tf source cannot say what exists, so `import hcl` may only ever produce a cloudmap.blueprint/v1 document.';

const strippedCode = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const FORBIDDEN: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/['"`]cloudmap\.snapshot\/v1['"`]/, 'writes the snapshot schema tag'],
  [/\bSNAPSHOT_SCHEMA\b/, 'uses the snapshot schema constant'],
  [/\b(validateSnapshot|safeValidateSnapshot|buildSnapshot|importTfstateV4|importTfShowState|importTfShowPlan|importCfn|importCdk|importPulumi)\b/, 'calls a snapshot importer or validator'],
  [/:\s*(Promise<)?(Snapshot|TerraformImport)\b/, 'declares a snapshot-shaped return type'],
  [/\bsceneOfSnapshot\b/, 'draws a snapshot'],
  [/\b(toSnapshot|asSnapshot|snapshotFrom|makeSnapshot|publishSnapshot)\b/, 'names an HCL -> Snapshot function'],
]);

/** Every file of the `import hcl` path. */
const FILES: readonly string[] = Object.freeze(['./import-hcl.ts', './hcl-tool.ts']);

const violationsOf = (file: string, source: string): readonly string[] =>
  FORBIDDEN.filter(([pattern]) => pattern.test(strippedCode(source))).map(([, reason]) => `${file} ${reason}`);

describe('the import hcl path constructs no Snapshot', () => {
  it('flags a fabricated offender, so the scan is known to have teeth', () => {
    expect(violationsOf('fabricated.ts', 'export const run = async () => validateSnapshot(rows);')).toEqual([
      'fabricated.ts calls a snapshot importer or validator',
    ]);
  });

  it('finds nothing in the files of the path', () => {
    const violations = FILES.flatMap((file) => violationsOf(file, readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')));
    expect(violations, `${WHY}\nOffending: ${violations.join(', ')}`).toEqual([]);
  });

  it('seeds the blueprint through the one-way door and not through a parallel entry point', () => {
    const source = readFileSync(fileURLToPath(new URL('./import-hcl.ts', import.meta.url)), 'utf8');
    expect(source).toMatch(/seedBlueprint\(\{\s*\n\s*from: 'hcl'/);
  });
});
