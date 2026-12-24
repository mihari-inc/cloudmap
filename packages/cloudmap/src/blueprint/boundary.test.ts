// SPDX-License-Identifier: MIT
/**
 * THE HARD BOUNDARY OF ADR-15, asserted mechanically.
 *
 * A `Snapshot` is an OBSERVATION: an agent saw an estate and signed what it saw, the
 * server stamps `firstSeenAt` / `lastSeenAt` on it, and a content hash decides whether a
 * push is new. A blueprint and a manual layer are ASSERTIONS: someone drew them. The one
 * thing that must never happen is an assertion entering the system through the door
 * observations use — a drawn box arriving as a discovered resource, inventing history
 * nobody observed, and colliding with (or displacing) the real row when discovery next
 * runs. `seedBlueprint` exists; the reverse does not, and this test is what keeps it
 * that way when somebody later adds "just a small exporter".
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as blueprint from './index.js';
import * as manual from '../manual/index.js';

const WHY = [
  'ADR-15: a Blueprint and a manual op log are ASSERTIONS; a Snapshot is an OBSERVATION.',
  'seedBlueprint() is the only door between them and it opens ONE WAY.',
  'If you need a drawing to reach a host, hand it the Blueprint document or a composed view —',
  'never a snapshot-shaped object, which would let authored data enter through the ingest path,',
  'be stamped with firstSeenAt/lastSeenAt it never earned, and collide with the observed row.',
].join(' ');

/**
 * Comment-blind source scan. Comments talk about snapshots constantly and must keep
 * being able to; only executable code is inspected. `//` preceded by `:` is left alone
 * so a `https://` inside a string does not swallow the rest of the line.
 */
const strippedCode = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Every way a module could start building, importing or returning a snapshot. */
const FORBIDDEN: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/['"`]cloudmap\.snapshot\/v1['"`]/, 'writes the snapshot schema tag'],
  [/\bSNAPSHOT_SCHEMA\b/, 'uses the snapshot schema constant'],
  [/\btakenAt\s*:/, 'fills a snapshot envelope field (takenAt)'],
  [/\bcoverage\s*:/, 'fills a snapshot envelope field (coverage)'],
  [/\bstats\s*:/, 'fills a snapshot envelope field (stats)'],
  [/from '[^']*model\/snapshot\.js'/, 'imports the snapshot module'],
  [/\b(SnapshotSchema|validateSnapshot|safeValidateSnapshot|computeStats|verifySnapshotId|contentHash)\b/, 'calls a snapshot builder or validator'],
  [/:\s*(Promise<)?Snapshot\b/, 'declares a Snapshot return type'],
  [/\b(toSnapshot|asSnapshot|intoSnapshot|snapshotFrom|buildSnapshot|makeSnapshot|publishSnapshot)\b/, 'names a Blueprint -> Snapshot function'],
]);

interface Violation {
  readonly file: string;
  readonly reason: string;
}

/** The violations in one file's source, or an empty list. */
export const snapshotConstructions = (file: string, source: string): readonly Violation[] => {
  const code = strippedCode(source);
  return FORBIDDEN.filter(([pattern]) => pattern.test(code)).map(([, reason]) => ({ file, reason }));
};

const sourcesOf = (directory: string): readonly (readonly [string, string])[] => {
  const dir = fileURLToPath(new URL(directory, import.meta.url));
  return readdirSync(dir)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('.spec.ts'))
    .map((file) => [`${directory}${file}`, readFileSync(`${dir}${file}`, 'utf8')] as const);
};

describe('no code path constructs a Snapshot from a Blueprint or a manual layer', () => {
  it('flags a fabricated offender, so the scan is known to have teeth', () => {
    const offender = "export const toSnapshot = (doc: Blueprint): Snapshot => ({ schema: 'cloudmap.snapshot/v1', takenAt: doc.at });";
    expect(snapshotConstructions('fabricated.ts', offender).map((v) => v.reason)).toEqual(
      expect.arrayContaining(['writes the snapshot schema tag', 'fills a snapshot envelope field (takenAt)', 'names a Blueprint -> Snapshot function']),
    );
  });

  it('ignores the word in a comment, because the design has to be explainable', () => {
    expect(snapshotConstructions('commented.ts', '/** never returns a Snapshot, see validateSnapshot */\nexport const x = 1;')).toEqual([]);
    expect(snapshotConstructions('commented.ts', '// SNAPSHOT_SCHEMA is not used here\nexport const y = 2;')).toEqual([]);
  });

  it('finds nothing in src/blueprint/** or src/manual/**', () => {
    const violations = [...sourcesOf('./'), ...sourcesOf('../manual/')].flatMap(([file, source]) => snapshotConstructions(file, source));
    expect(violations, `${WHY}\nOffending files: ${violations.map((v) => `${v.file} ${v.reason}`).join(', ')}`).toEqual([]);
  });
});

describe('neither subpath exports a way out', () => {
  it('exposes no function whose name suggests a snapshot', () => {
    const exported = [...Object.keys(blueprint), ...Object.keys(manual)];
    const suspects = exported.filter((name) => /snapshot/i.test(name));
    expect(suspects, `${WHY}\nExported: ${suspects.join(', ')}`).toEqual([]);
  });

  it('exposes seedBlueprint, the one-way door, and nothing facing the other way', () => {
    expect(typeof blueprint.seedBlueprint).toBe('function');
    expect([...blueprint.SEED_KINDS]).toContain('snapshot');
    expect(Object.keys(blueprint).filter((name) => /^(seed|import|emit|push)/.test(name)).sort()).toEqual(['seedBlueprint', 'seedGeometry']);
  });
});
