// SPDX-License-Identifier: MIT
/**
 * Development-only ESM resolve hook.
 *
 * It lets the CLI run straight from the workspace TypeScript sources, before the
 * engine's `dist/` subpath bundles exist:
 *
 * - `@mihari/cloudmap` and `@mihari/cloudmap/<subpath>` resolve to the engine's
 *   `src/<subpath>/index.ts`;
 * - a relative `./x.js` imported from a `.ts` file resolves to `./x.ts`
 *   (the NodeNext convention every source file in this repository follows).
 *
 * Nothing here ships: `src/` is not part of the published tarball, and the built
 * CLI resolves `@mihari/cloudmap/*` through the package's own `exports` map.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CORE_PACKAGE = '@mihari/cloudmap';
const CORE_SOURCE = new URL('../../../cloudmap/src/', import.meta.url);
const TS_PARENT = /\.m?ts$/;
const JS_SPECIFIER = /\.js$/;

/** Source entry of an engine subpath, or `undefined` when the specifier is not one. */
const coreEntry = (specifier) => {
  if (specifier === CORE_PACKAGE) return new URL('index.ts', CORE_SOURCE);
  if (!specifier.startsWith(`${CORE_PACKAGE}/`)) return undefined;
  const subpath = specifier.slice(CORE_PACKAGE.length + 1);
  if (subpath === 'package.json') return undefined;
  for (const candidate of [`${subpath}/index.ts`, `${subpath}.ts`]) {
    const url = new URL(candidate, CORE_SOURCE);
    if (existsSync(fileURLToPath(url))) return url;
  }
  return undefined;
};

/**
 * @param {string} specifier
 * @param {{ parentURL?: string }} context
 * @param {(specifier: string, context: object) => Promise<object>} next
 */
export async function resolve(specifier, context, next) {
  const entry = coreEntry(specifier);
  if (entry !== undefined) return next(entry.href, { ...context, parentURL: import.meta.url });

  const parent = context.parentURL ?? '';
  if (specifier.startsWith('.') && JS_SPECIFIER.test(specifier) && TS_PARENT.test(parent)) {
    const candidate = new URL(specifier.replace(JS_SPECIFIER, '.ts'), parent);
    if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
  }
  return next(specifier, context);
}
