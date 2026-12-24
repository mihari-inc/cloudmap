// SPDX-License-Identifier: MIT
import { defineConfig, type Options } from 'tsup';

/** TypeScript 6 rejects the deprecated `baseUrl` that tsup's dts worker injects (TS5101). */
const dts = { compilerOptions: { ignoreDeprecations: '6.0' } } as const;

/**
 * Entry points of the dual CJS/ESM subpaths (05-TECH-DOC §2): every subpath the
 * CommonJS host `require()`s. The key is the artefact name, so `layout` emits
 * `dist/layout.js` + `dist/layout.cjs` + their declarations, which is exactly what
 * the `exports` map of package.json declares.
 */
const dualEntries = {
  index: 'src/index.ts',
  iac: 'src/iac/index.ts',
  layout: 'src/layout/index.ts',
  render: 'src/render/index.ts',
  icons: 'src/icons/index.ts',
  policy: 'src/policy/index.ts',
  blueprint: 'src/blueprint/index.ts',
  manual: 'src/manual/index.ts',
  pricing: 'src/pricing/index.ts',
  posture: 'src/posture/index.ts',
  /**
   * Per-provider type tables as their own subpaths (`./registry/azure`, `./registry/gcp`).
   *
   * They are NOT in `defaultRegistry` any more — the browser closure of `./view` and
   * `./render` was carrying 5.5 kB gzip of rows a viewer never reads. `layout()` loads
   * them on demand; these entries are the sync escape hatch for a host that wants the
   * rows eagerly and composes its own registry, and they give the dynamic `import()` in
   * `src/registry/lazy.ts` a chunk of its own to land in.
   */
  'registry-azure': 'src/registry/azure-types.ts',
  'registry-gcp': 'src/registry/gcp-types.ts',
  otel: 'src/otel/index.ts',
  /** `./protocol` under the `node` condition: same source, gzip may take the `node:zlib` path. */
  'protocol.node': 'src/protocol/index.ts',
};

/**
 * ESM-only artefacts: the browser viewer, the universal `./protocol` build served to
 * `workerd` / `deno` / `default`, and the two Web Worker entries of `./layout`.
 */
const esmOnlyEntries = {
  view: 'src/view/index.ts',
  protocol: 'src/protocol/index.ts',
  'layout-worker': 'src/layout/worker.ts',
  'layout-worker-inline': 'src/layout/worker-inline.ts',
};

/**
 * ESM-only dependencies that must be inlined into the CJS artefacts, or
 * `require('@mihari/cloudmap/layout')` fails with `ERR_REQUIRE_ESM` (05-TECH-DOC §2).
 */
const bundledIntoCjs = ['jsondiffpatch', 'potpack'];

/**
 * `optionalDependencies` are not externalised by tsup automatically: both are loaded
 * through `await import()` and must stay runtime resolutions, so a build machine
 * without the napi prebuilds still produces a working bundle.
 */
const optional = ['@resvg/resvg-js', '@dagrejs/dagre', '@aws-sdk/client-pricing'];

/**
 * The ESM artefacts are built together with code splitting on, so the model, the type
 * registry and the Tier-1 icon sprite exist once in `dist/` and a page that loads both
 * `./view` and `./render` downloads them once. CommonJS cannot split: its artefacts are
 * self-contained, which is also why `noExternal` only applies there.
 *
 * Assets the bundles resolve by path at run time (the OFL font `./render` hands to
 * resvg) are copied into `dist/` by `scripts/copy-dist-assets.mjs`, which the package's
 * `build` script runs straight after tsup.
 */
const esm: Options = {
  entry: { ...dualEntries, ...esmOnlyEntries },
  format: ['esm'],
  dts,
  splitting: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  outDir: 'dist',
  external: optional,
};

const cjs: Options = {
  entry: dualEntries,
  format: ['cjs'],
  dts,
  splitting: false,
  sourcemap: true,
  target: 'node22',
  outDir: 'dist',
  external: optional,
  noExternal: bundledIntoCjs,
};

/**
 * WHICH PASS THIS INVOCATION RUNS — `esm`, `cjs`, or, when unset, both.
 *
 * tsup puts the configs of an array through one `Promise.all`, and every config
 * asking for `dts` spawns a Worker of its own. Declaration bundling is the
 * expensive half of this build — ~2.3 GB of old space for the ESM pass alone,
 * against 0.8 GB for either a `tsc --noEmit` or a plain `--emitDeclarationOnly`
 * over the very same files — so the two workers side by side peaked at 5.5 GB
 * RSS, and on a runner whose default heap sits below what ONE pass needs the
 * worker died with ERR_WORKER_OUT_OF_MEMORY before emitting a line.
 *
 * WHERE THAT MEMORY GOES, because it is not obvious and it is not rollup:
 * rollup-plugin-dts builds its TypeScript programs by walking the entries and
 * starting a new one whenever the directory changes, each with a compiler host
 * of its own — so nothing is shared between them. Measured here: 1 entry is 1
 * program and 330 source files; the eighteen entries below are SIXTEEN programs
 * and 4 615 source files, every file of the package parsed some fourteen times
 * over. Peak tracks that count and nothing else, at ~0.57 MB per parsed file
 * (0.55 GB / 0.71 GB / 3.01 GB for 330 / 660 / 4 615), and `splitting` does not
 * move it by 10 MB.
 *
 * So `build` takes the two formats one after the other, which halves the peak,
 * and raises the ceiling over what one pass needs. Cutting the ENTRIES is what
 * would cut the rest, and is the one thing that must not be done here: the
 * `exports` map is the package's contract, and a subpath dropped to save a
 * program is a subpath a consumer can no longer import.
 *
 * UNSET STILL MEANS BOTH. A bare `tsup` has to keep producing a COMPLETE dist:
 * a half-written one satisfies the `exports` map's `.js` side and leaves every
 * `require()` path of package.json pointing at a `.cjs` file nobody wrote —
 * which `npm ci` resolves happily and only `require('@mihari/cloudmap')` fails.
 */
const pass = process.env.CLOUDMAP_BUILD_PASS;

export default defineConfig([
  ...(pass === 'cjs' ? [] : [esm]),
  ...(pass === 'esm' ? [] : [cjs]),
]);
