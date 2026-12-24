// SPDX-License-Identifier: MIT

/**
 * Transitive closure of the relative imports of a built ESM bundle.
 *
 * tsup splits the ESM build, so `dist/view.js` is a small entry that pulls the model,
 * the type registry and the icon sprite out of content-hashed `chunk-*.js` siblings.
 * The bytes a browser downloads for a subpath are the entry plus those chunks, and a
 * page that loads two subpaths downloads their union once — which is what the bundle
 * budget of 03-ARCHITECTURE §13 talks about. Hashed names cannot be listed by hand,
 * so the closure is computed from the emitted files.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** `from './chunk-X.js'`, `import './chunk-X.js'` and `import('./chunk-X.js')`. */
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.[^'"]*\.(?:js|mjs))['"]/g;

/**
 * @param {string} entry absolute path of a built ESM entry
 * @returns {readonly string[]} absolute paths of the entry and every module it pulls in,
 *   sorted, each listed once
 */
export const moduleClosure = (entry) => {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @param {string} file */
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const [, specifier] of source.matchAll(RELATIVE_IMPORT)) {
      walk(resolve(dirname(file), specifier));
    }
  };
  walk(resolve(entry));
  return Object.freeze([...seen].sort());
};

/**
 * Union of several closures, as paths relative to `cwd` (what `size-limit` globs).
 * @param {string} cwd
 * @param {readonly string[]} entries
 * @returns {readonly string[]}
 */
export const closureFiles = (cwd, entries) => {
  const union = new Set(entries.flatMap((entry) => moduleClosure(entry)));
  return Object.freeze([...union].sort().map((file) => relative(cwd, file)));
};

/**
 * @param {string} distDir
 * @param {readonly string[]} names entry file names inside `distDir`
 * @returns {readonly string[]} absolute entry paths
 */
export const distEntries = (distDir, names) => names.map((name) => join(distDir, name));
