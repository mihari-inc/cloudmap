// SPDX-License-Identifier: MIT

/**
 * Bundle budget of the browser artefacts (05-TECH-DOC §14 `size` job).
 *
 * 03-ARCHITECTURE §13 budgets `./view` + `./render` at 120 kB gzip, Tier-1 `<symbol>`
 * sprite included. Because the ESM build is code-split, the honest figure is the gzip
 * size of the union of both entries' module closures — a page that loads the viewer and
 * the exporter downloads the shared model / registry / sprite chunks once. The second
 * check keeps `./view` alone visible, since that is what a host page loads first.
 *
 * Run: `pnpm exec size-limit` (after `pnpm -r build`). Measured numbers: docs/perf.md.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closureFiles, distEntries } from './scripts/lib/esm-closure.mjs';

const rootDir = dirname(fileURLToPath(import.meta.url));
const distDir = join(rootDir, 'packages', 'cloudmap', 'dist');

export default [
  {
    name: '@mihari/cloudmap ./view + ./render (gzip, sprite included)',
    path: closureFiles(rootDir, distEntries(distDir, ['view.js', 'render.js'])),
    limit: '120 kB',
    gzip: true,
  },
  {
    name: '@mihari/cloudmap ./view alone (gzip)',
    path: closureFiles(rootDir, distEntries(distDir, ['view.js'])),
    limit: '120 kB',
    gzip: true,
  },
];
