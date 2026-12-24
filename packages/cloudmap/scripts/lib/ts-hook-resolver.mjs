// SPDX-License-Identifier: MIT
/**
 * ESM resolve hook: when a `.ts`/`.mts` module imports a relative `./x.js` and
 * only `./x.ts` exists on disk, resolve to the TypeScript source instead.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TS_PARENT = /\.m?ts$/;
const JS_SPECIFIER = /\.js$/;

/**
 * @param {string} specifier
 * @param {{ parentURL?: string }} context
 * @param {(specifier: string, context: object) => Promise<object>} next
 */
export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? '';
  if (specifier.startsWith('.') && JS_SPECIFIER.test(specifier) && TS_PARENT.test(parent)) {
    const candidate = new URL(specifier.replace(JS_SPECIFIER, '.ts'), parent);
    if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
  }
  return next(specifier, context);
}
