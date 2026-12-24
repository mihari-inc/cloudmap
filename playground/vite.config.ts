// SPDX-License-Identifier: MIT

/**
 * The playground's build.
 *
 * `base: './'` so the site works from a repository sub-path on GitHub Pages as well as
 * from a domain root. `fs.allow` reaches one level up because the playground imports
 * the engine from `packages/cloudmap/dist` — the built artefact, on purpose: an alias
 * to `src` would let a broken build render here anyway.
 *
 * Nothing is fetched from anywhere but this origin (docs/egress.md), which is also why
 * there is no `optimizeDeps` CDN, no font plugin and no analytics.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  base: './',
  build: {
    outDir: resolve(here, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    // The elkjs GWT bundle is over 1 MB before gzip and lives in its own worker chunk;
    // warning about it on every build would train us to ignore the warning.
    chunkSizeWarningLimit: 2048,
  },
  server: { fs: { allow: [resolve(here, '..')] } },
  worker: { format: 'es' },
});
