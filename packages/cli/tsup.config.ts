// SPDX-License-Identifier: MIT
import { defineConfig } from 'tsup';

/** TypeScript 6 rejects the deprecated `baseUrl` that tsup's dts worker injects (TS5101). */
const dts = { compilerOptions: { ignoreDeprecations: '6.0' } } as const;

/**
 * One ESM bundle plus one chunk per command: `src/index.ts` reaches every command
 * through `await import('./commands/<name>.js')`, so splitting keeps `cloudmap --help`
 * from loading zod, elkjs or the icon sprite. `@mihari/cloudmap` and its subpaths stay
 * external — they resolve through the engine's own `exports` map at run time.
 */
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  dts,
  splitting: true,
  sourcemap: true,
  clean: true,
  target: 'node22',
  outDir: 'dist',
  external: [/^@mihari\/cloudmap(\/.*)?$/],
});
