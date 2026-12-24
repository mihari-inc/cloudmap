#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/** Fails when a repository file contains an absolute home path or the sponsor's private names. */
import { readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findForbiddenText } from './lib/forbidden-text.mjs';
import { listRepositoryFiles } from './lib/tracked-files.mjs';

const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.woff', '.woff2', '.tgz', '.ico', '.pdf']);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const hits = listRepositoryFiles(rootDir)
  .filter((file) => !BINARY_EXTENSIONS.has(extname(file)))
  .flatMap((file) => findForbiddenText(file, readFileSync(join(rootDir, file), 'utf8')));

if (hits.length === 0) {
  console.log('[ok] no forbidden text in repository files');
} else {
  console.error('[FAIL] forbidden text (absolute home path or private name):');
  for (const hit of hits) console.error(`  - ${hit.file}:${hit.line}`);
}
process.exitCode = hits.length === 0 ? 0 : 1;
