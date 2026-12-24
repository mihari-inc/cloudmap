// SPDX-License-Identifier: MIT
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * The engine's `dist/` subpath bundles do not exist during development, so tests
 * resolve `@mihari/cloudmap[/subpath]` to the workspace sources — the same mapping
 * `src/dev/resolver.mjs` applies to the spawned CLI.
 */
const coreSource = (subpath: string): string =>
  fileURLToPath(new URL(`../cloudmap/src/${subpath}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@mihari\/cloudmap$/, replacement: coreSource('index.ts') },
      { find: /^@mihari\/cloudmap\/(.+)$/, replacement: coreSource('$1/index.ts') },
    ],
  },
  test: {
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts', 'src/testing.ts', 'src/agent/loop-testing.ts'],
      reporter: ['text', 'lcov'],
    },
  },
});
