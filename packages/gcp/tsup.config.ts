// SPDX-License-Identifier: MIT
import { defineConfig } from 'tsup';

/** TypeScript 6 rejects the deprecated `baseUrl` that tsup's dts worker injects (TS5101). */
const dts = { compilerOptions: { ignoreDeprecations: '6.0' } } as const;

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  dts,
  sourcemap: true,
  clean: true,
  target: 'node22',
  outDir: 'dist',
});
