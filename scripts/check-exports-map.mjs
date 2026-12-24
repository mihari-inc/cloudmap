#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Asserts that every file the `exports` map (and `typesVersions`) of each workspace
 * package promises was actually emitted by the build, and that every subpath a
 * `node10` TypeScript host resolves has a `typesVersions` entry.
 *
 * Run after `pnpm -r build`. Without a `dist/`, it reports the package as skipped
 * instead of failing, so it is safe to run in a clean checkout.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WORKSPACE_PACKAGES } from './lib/license-policy.mjs';
import { promisedFiles, subpathsNeedingTypesVersions } from './lib/exports-map.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** @type {string[]} */
const failures = [];

for (const dir of WORKSPACE_PACKAGES) {
  const packageDir = join(rootDir, 'packages', dir);
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  if (!existsSync(join(packageDir, 'dist'))) {
    console.log(`[skip] ${manifest.name}: no dist/ (run pnpm -r build)`);
    continue;
  }
  const missing = promisedFiles(manifest).filter((file) => !existsSync(join(packageDir, file)));
  for (const file of missing) failures.push(`${manifest.name} promises ${file}, which the build does not emit`);

  const declared = Object.keys(manifest.typesVersions?.['*'] ?? {});
  const unreachable = subpathsNeedingTypesVersions(manifest).filter((subpath) => !declared.includes(subpath));
  for (const subpath of unreachable) {
    failures.push(`${manifest.name} subpath "./${subpath}" has no typesVersions entry (node10 hosts see no types)`);
  }
  if (missing.length === 0 && unreachable.length === 0) console.log(`[ok] ${manifest.name} exports map matches dist/`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`  ${failure}`);
  process.exitCode = 1;
}
