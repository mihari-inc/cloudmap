#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/** Fails when a source file lacks the header of the licence it is under, or a derived one its origin. */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { headerProblem, needsSpdxHeader } from './lib/headers.mjs';
import { listRepositoryFiles } from './lib/tracked-files.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = listRepositoryFiles(rootDir)
  .filter(needsSpdxHeader)
  .flatMap((file) => {
    const problem = headerProblem(file, readFileSync(join(rootDir, file), 'utf8'));
    return problem === null ? [] : [`${file}: ${problem}`];
  });

if (problems.length === 0) {
  console.log('[ok] every source file starts with the header of its licence');
} else {
  console.error('[FAIL] these files do not start with the header of their licence:');
  for (const problem of problems) console.error(`  - ${problem}`);
}
process.exitCode = problems.length === 0 ? 0 : 1;
