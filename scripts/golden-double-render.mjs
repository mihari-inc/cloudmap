#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Determinism gate: imports every IaC fixture into a snapshot, then renders that
 * snapshot twice through the CLI and compares the outputs byte for byte.
 *
 * `render` takes a `cloudmap.snapshot/v1` snapshot or a `cloudmap.scene/v1`
 * scene as a positional argument — never a raw Terraform document — so the
 * import step is what turns a fixture into something renderable. Skips (exit 0)
 * while no fixture or no render command exists.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(rootDir, 'fixtures', 'tfstate');
const cli = join(rootDir, 'packages', 'cli', 'bin', 'cloudmap.mjs');
const FORMATS = Object.freeze(['svg', 'json', 'drawio', 'd2', 'mermaid']);

/** Suffix of an importable fixture → the `import tf` flag that reads it. */
const IMPORT_FLAGS = Object.freeze([
  ['.show-state.json', '--show'],
  ['.show-plan.json', '--plan'],
  ['.tfstate.json', '--state'],
]);

/** `import` exits 2 when a coverage row is not `ok`; the document is still written. */
const IMPORT_OK = Object.freeze([0, 2]);

/**
 * Importable fixtures with the flag each one needs.
 *
 * `*.golden.json` are the importer's committed outputs (snapshots, not inputs)
 * and `unsupported-*.json` are deliberately-invalid rejection fixtures: neither
 * is an estate to render.
 *
 * @returns {readonly {name: string, flag: string}[]}
 */
const fixtures = () => {
  if (!existsSync(fixtureDir)) return [];
  return readdirSync(fixtureDir)
    .filter((name) => name.endsWith('.json') && !name.endsWith('.golden.json') && !name.startsWith('unsupported-'))
    .sort()
    .flatMap((name) => {
      const match = IMPORT_FLAGS.find(([suffix]) => name.endsWith(suffix));
      return match === undefined ? [] : [{ name, flag: match[1] }];
    });
};

/**
 * Runs the CLI once.
 *
 * @param {readonly string[]} argv
 * @param {readonly number[]} accept
 * @returns {void}
 */
const runCli = (argv, accept) => {
  const result = spawnSync(process.execPath, [cli, ...argv], { cwd: rootDir, stdio: 'pipe', encoding: 'utf8' });
  if (result.error !== undefined && result.error !== null) throw result.error;
  if (!accept.includes(result.status ?? 1)) {
    throw new Error(`cloudmap ${argv[0] ?? ''} exited ${String(result.status)}: ${(result.stderr ?? '').trim()}`);
  }
};

/**
 * @param {{name: string, flag: string}} fixture
 * @param {string} outDir
 * @returns {string} path of the imported snapshot
 */
const importOnce = (fixture, outDir) => {
  const out = join(outDir, `${fixture.name}.snapshot.json`);
  runCli(['import', 'tf', fixture.flag, join(fixtureDir, fixture.name), '-o', out], IMPORT_OK);
  return out;
};

/**
 * @param {string} snapshot
 * @param {string} name
 * @param {string} format
 * @param {string} outDir
 * @returns {Buffer}
 */
const renderOnce = (snapshot, name, format, outDir) => {
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${name}.${format}`);
  runCli(['render', snapshot, '--format', format, '-o', out], [0]);
  return readFileSync(out);
};

const main = () => {
  const files = fixtures();
  if (files.length === 0) {
    console.log('[skip] golden double-render: no importable fixture under fixtures/tfstate yet');
    return 0;
  }
  const scratch = mkdtempSync(join(tmpdir(), 'cloudmap-golden-'));
  const mismatches = files.flatMap((fixture) => {
    let snapshot;
    try {
      snapshot = importOnce(fixture, scratch);
    } catch (error) {
      return [`${fixture.name} (import): ${error instanceof Error ? error.message : String(error)}`];
    }
    return FORMATS.flatMap((format) => {
      try {
        const first = renderOnce(snapshot, fixture.name, format, join(scratch, 'a'));
        const second = renderOnce(snapshot, fixture.name, format, join(scratch, 'b'));
        return first.equals(second) ? [] : [`${fixture.name} (${format}): two runs differ`];
      } catch (error) {
        return [`${fixture.name} (${format}): ${error instanceof Error ? error.message : String(error)}`];
      }
    });
  });
  if (mismatches.length === 0) {
    console.log(`[ok] ${String(files.length)} fixture(s) import and render identically twice`);
    return 0;
  }
  console.error('[FAIL] non-deterministic or failing render:');
  for (const item of mismatches) console.error(`  - ${item}`);
  return 1;
};

process.exitCode = main();
