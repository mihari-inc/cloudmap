#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Asserts the two copyleft exceptions resolve to their pinned versions and that they,
 * plus the CJS-bundled permissive works, are named in THIRD_PARTY_LICENSES.md.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkExceptions } from './lib/license-exceptions.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const thirdPartyText = readFileSync(join(rootDir, 'THIRD_PARTY_LICENSES.md'), 'utf8');
const result = checkExceptions({ packageDir: join(rootDir, 'packages', 'cloudmap'), thirdPartyText });

if (result.ok) {
  console.log('[ok] licence exceptions match their pins and THIRD_PARTY_LICENSES.md');
} else {
  console.error('[FAIL] licence exceptions:');
  for (const problem of result.problems) console.error(`  - ${problem}`);
}
process.exitCode = result.ok ? 0 : 1;
