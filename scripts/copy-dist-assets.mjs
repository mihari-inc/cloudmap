#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Copies the non-JavaScript assets the built engine resolves at runtime next to its
 * bundles. Today that is the OFL font `./render/png.ts` hands to resvg, which looks
 * for `./fonts/<file>` relative to its own module URL (`dist/fonts/…` in a tarball,
 * `src/render/fonts/…` when running from source).
 *
 * Run after `tsup` from the package's own `build` script; `dist/` is already created.
 */
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const coreDir = join(rootDir, 'packages', 'cloudmap');

/** Directories copied verbatim into `dist/`, as `[from, to]` pairs relative to the package. */
const ASSET_DIRECTORIES = Object.freeze([['src/render/fonts', 'dist/fonts']]);

for (const [from, to] of ASSET_DIRECTORIES) {
  const target = join(coreDir, to);
  await mkdir(dirname(target), { recursive: true });
  await cp(join(coreDir, from), target, { recursive: true });
  console.log(`[ok] copied ${from} -> ${to}`);
}
