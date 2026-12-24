// SPDX-License-Identifier: MIT

/**
 * Agreement between a package's `exports` map and what its build actually emits.
 *
 * The map is a promise made to every consumer and to `attw`; a subpath that names a file
 * the build does not produce fails only at install time, in someone else's project. This
 * derives the file list from the map (plus `typesVersions`, which is how a `node10`
 * TypeScript host — a CommonJS NestJS build, say — resolves subpath types at all) so a
 * script and a test can assert every target exists.
 */

/**
 * @typedef {string | { readonly [condition: string]: ExportsValue }} ExportsValue
 */

/**
 * Every file path a value of the map points at, in declaration order.
 * @param {ExportsValue} value
 * @returns {readonly string[]}
 */
export const targetsOf = (value) =>
  typeof value === 'string' ? [value] : Object.values(value).flatMap((nested) => targetsOf(nested));

/**
 * Every relative file path a manifest promises: `exports` leaves and `typesVersions`
 * targets, each listed once, sorted.
 * @param {{ readonly exports?: Record<string, ExportsValue>, readonly typesVersions?: Record<string, Record<string, readonly string[]>> }} manifest
 * @returns {readonly string[]}
 */
export const promisedFiles = (manifest) => {
  const fromExports = Object.values(manifest.exports ?? {}).flatMap((value) => targetsOf(value));
  const fromTypes = Object.values(manifest.typesVersions ?? {}).flatMap((mapping) =>
    Object.values(mapping).flat(),
  );
  return Object.freeze([...new Set([...fromExports, ...fromTypes])].sort());
};

/**
 * The subpaths of `exports` that a `node10` resolver cannot reach without a
 * `typesVersions` entry: every declaration-carrying subpath other than the root.
 * @param {{ readonly exports?: Record<string, ExportsValue> }} manifest
 * @returns {readonly string[]} subpath keys, without the leading `./`
 */
export const subpathsNeedingTypesVersions = (manifest) =>
  Object.freeze(
    Object.entries(manifest.exports ?? {})
      .filter(([key, value]) => key !== '.' && typeof value === 'object' && value !== null)
      .filter(([, value]) => targetsOf(value).some((target) => target.endsWith('.d.ts')))
      .map(([key]) => key.slice(2))
      .sort(),
  );
