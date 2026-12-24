// SPDX-License-Identifier: MIT
import { defineConfig } from 'vitest/config';

/** Root config: tests of the repository scripts only (packages have their own). */
export default defineConfig({
  test: {
    include: ['scripts/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['scripts/lib/**/*.mjs'],
      reporter: ['text'],
    },
  },
});
