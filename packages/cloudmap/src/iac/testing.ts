// SPDX-License-Identifier: MIT

/**
 * Test-only helpers of the IaC module: fixture loading and the golden-file
 * comparison. Not exported from `./iac`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { canonicalJson } from '../model/ids.js';
import type { Resource } from '../model/resource.js';
import { TF_ADDRESS_PREFIX } from './resource.js';

const FIXTURES_ROOT = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const FIXTURES_DIR = `${FIXTURES_ROOT}tfstate/`;

/** Absolute path of a file under the repository's `fixtures/` directory. */
export const fixturePath = (relative: string): string => `${FIXTURES_ROOT}${relative}`;

/** Reads one `fixtures/<relative>` file as text (YAML templates, manifests). */
export const loadFixtureText = (relative: string): string => readFileSync(fixturePath(relative), 'utf8');

/** Reads one `fixtures/<relative>` JSON document. */
export const loadFixtureJson = (relative: string): unknown => JSON.parse(loadFixtureText(relative)) as unknown;

/** Reads one `fixtures/tfstate/<name>` document. */
export const loadTfFixture = (name: string): unknown => JSON.parse(readFileSync(`${FIXTURES_DIR}${name}`, 'utf8')) as unknown;

/** Fixed instant used by every golden so the output is reproducible. */
export const GOLDEN_TAKEN_AT = '2026-09-08T00:00:00.000Z';

const goldenPath = (name: string): string => (name.includes('/') ? fixturePath(name) : `${FIXTURES_DIR}${name}`);

/**
 * The committed golden, or the freshly written one when `UPDATE_GOLDEN=1` — the
 * test still compares afterwards, so an update run that produces something
 * invalid still fails.
 *
 * ONE SPELLING, ON PURPOSE. This used to read `CLOUDMAP_UPDATE_GOLDEN` while
 * `src/render/golden.test.ts` read `UPDATE_GOLDEN`, so the repository had two
 * refresh flags that each silently did nothing for the other half of the
 * goldens, and reports were written telling people to use the wrong one.
 */
export const readGolden = (name: string, actual: unknown): unknown => {
  if (process.env['UPDATE_GOLDEN'] === '1') {
    writeFileSync(goldenPath(name), `${JSON.stringify(actual, null, 2)}\n`);
  }
  return JSON.parse(readFileSync(goldenPath(name), 'utf8')) as unknown;
};

/** Canonical JSON of a value, for order-insensitive comparisons. */
export const canonical = (value: unknown): string => canonicalJson(value);

/** Snapshot resources keyed by their Terraform address (through the `tf:<address>` aka). */
export const byAddress = (snapshot: { readonly resources: readonly Resource[] }): ReadonlyMap<string, Resource> => {
  const map = new Map<string, Resource>();
  for (const resource of snapshot.resources) {
    for (const alias of [resource.nativeId, ...resource.akas]) {
      if (alias.startsWith(TF_ADDRESS_PREFIX)) map.set(alias.slice(TF_ADDRESS_PREFIX.length), resource);
    }
  }
  return map;
};
