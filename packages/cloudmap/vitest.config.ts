// SPDX-License-Identifier: MIT
import { defineConfig } from 'vitest/config';

/**
 * V8 coverage instrumentation costs enough wall time to make a timing budget
 * fail on a machine that meets it, so the tests that measure one read this flag
 * and stand down under `--coverage` rather than measuring an instrumented run.
 */
const instrumented = process.argv.some((arg) => arg === '--coverage' || arg.startsWith('--coverage.') || arg.startsWith('--coverage='));

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
    passWithNoTests: true,
    env: instrumented ? { CLOUDMAP_V8_COVERAGE: '1' } : {},
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
      reporter: ['text', 'lcov'],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
