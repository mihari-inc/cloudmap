#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * The browser entries must not drag a Node builtin behind them.
 *
 * `dist/layout-worker.js` imported `loadElk` from `runner-node.ts`, so its chunk also
 * carried `import("fs")` and `import("web-worker")`: every browser bundler building
 * this worker had to externalise a Node builtin, and the shape of that failure is a
 * silent one — a warning during the build, a runtime error on the first drop. This
 * script fails the build instead.
 *
 * It walks the real emitted closure (entry + content-hashed chunks, the same walk the
 * bundle budget uses) and rejects any import of a Node builtin, bare or `node:`-prefixed.
 *
 * Run: `node scripts/check-browser-graph.mjs` (after `pnpm -r build`).
 */
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closureFiles, distEntries, moduleClosure } from './lib/esm-closure.mjs';
import { providerTableHits } from './lib/provider-tables.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(rootDir, 'packages', 'cloudmap', 'dist');

/** Entries a browser loads directly. `./view` is the viewer; the worker is the layout thread. */
const BROWSER_ENTRIES = Object.freeze(['layout-worker.js', 'view.js']);

/**
 * The pair a map viewer downloads, and the only closure the lazily-split provider
 * tables must stay out of.
 *
 * NOT the layout worker: `layout()` is precisely the async path that loads those tables,
 * so its graph is meant to reach them — on demand, in a chunk of their own.
 */
const VIEWER_ENTRIES = Object.freeze(['view.js', 'render.js']);

/** `web-worker` is the Node `worker_threads` shim: browser-side it is dead weight and a resolution error. */
const FORBIDDEN_PACKAGES = Object.freeze(['web-worker']);

const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

/** Every specifier imported statically or dynamically, quoted with ' or ". */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

/** @type {string[]} */
const problems = [];

for (const entry of BROWSER_ENTRIES) {
  for (const file of moduleClosure(join(distDir, entry))) {
    const source = readFileSync(file, 'utf8');
    for (const [, specifier] of source.matchAll(SPECIFIER)) {
      const offending = builtins.has(specifier) || FORBIDDEN_PACKAGES.includes(specifier);
      if (offending) problems.push(`${entry} -> ${relative(rootDir, file)} imports ${JSON.stringify(specifier)}`);
    }
  }
}

if (problems.length > 0) {
  console.error('[fail] a browser entry pulls a Node-only module into its graph:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

// The same failure shape as above, one level up: a provider type table reattaching
// itself to the viewer is a silent 5.5 kB gzip regression inside a 120 kB budget, and
// the only thing that would say so is the budget, one build later.
const tables = providerTableHits(
  closureFiles(distDir, distEntries(distDir, VIEWER_ENTRIES)).map((file) => join(distDir, file)),
  (file) => readFileSync(file, 'utf8'),
);
if (tables.length > 0) {
  console.error('[fail] a lazily-split provider type table is back in the viewer closure:');
  for (const hit of tables) console.error(`  ${relative(rootDir, hit.file)} carries the ${hit.provider} table`);
  process.exit(1);
}

console.log(`[ok] ${BROWSER_ENTRIES.join(', ')}: no Node builtin in the browser graph`);
console.log(`[ok] ${VIEWER_ENTRIES.join(' + ')}: no lazily-split provider type table`);
