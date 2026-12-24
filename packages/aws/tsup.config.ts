// SPDX-License-Identifier: MIT
import { defineConfig } from 'tsup';

/** TypeScript 6 rejects the deprecated `baseUrl` that tsup's dts worker injects (TS5101). */
const dts = { compilerOptions: { ignoreDeprecations: '6.0' } } as const;

/**
 * `./coverage` is the one subpath built for CommonJS too, and the reason is its
 * consumer. The published service catalogue is a frozen table — no AWS SDK
 * import, no I/O — and the Mihari app reads it to fill the `unobserved` cells of
 * its coverage matrix. That app is a NestJS process compiled to CommonJS, so
 * without a `.cjs` artefact the only ways in are an ESM/CJS bridge or a second
 * copy of the table in the app, and a second copy is exactly the drift the
 * catalogue exists to prevent.
 *
 * `index` stays ESM-only: it reaches the AWS SDK and its consumers (the CLI, the
 * Lambda agent) are ESM.
 *
 * Same two-config shape as `packages/cloudmap/tsup.config.ts`, with one
 * difference: NEITHER pass cleans. tsup runs the two configs concurrently and
 * its `clean` wipes the whole `outDir` (an array of globs only ADDS patterns to
 * `**\/*`), so a `clean` in either pass deletes the other's declarations —
 * observed: `dist/coverage.d.cts` written by the CJS pass, then removed by the
 * ESM pass. The `build` script empties `dist/` once, before tsup starts.
 */
const dualEntries = {
  coverage: 'src/coverage.ts',
};

export default defineConfig([
  {
    entry: { index: 'src/index.ts', ...dualEntries },
    format: ['esm'],
    dts,
    splitting: true,
    sourcemap: true,
    target: 'node22',
    outDir: 'dist',
  },
  {
    entry: dualEntries,
    format: ['cjs'],
    dts,
    splitting: false,
    sourcemap: true,
    target: 'node22',
    outDir: 'dist',
  },
]);
