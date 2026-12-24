// SPDX-License-Identifier: MIT

/**
 * Derives the `require()` / `import()` smoke checks of a package from its exports map,
 * so the pack job never hard-codes a subpath list that drifts from `package.json`.
 */

/** @typedef {string | { readonly [condition: string]: ExportsValue }} ExportsValue */

/**
 * @param {ExportsValue} value
 * @param {string} condition
 * @returns {boolean}
 */
const hasCondition = (value, condition) => {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, nested]) => key === condition || hasCondition(nested, condition));
};

/**
 * @param {ExportsValue} value
 * @returns {string | undefined} the first `default` leaf reachable without another condition
 */
const findDefault = (value) => {
  if (typeof value === 'string') return value;
  const fallback = value['default'];
  return fallback === undefined ? undefined : findDefault(fallback);
};

/**
 * @param {ExportsValue} value
 * @param {string} condition
 * @returns {string | undefined} the leaf under `condition`, searched depth-first through nested conditions
 */
const findCondition = (value, condition) => {
  if (typeof value === 'string') return undefined;
  for (const [key, nested] of Object.entries(value)) {
    if (key === 'types') continue;
    const found = key === condition ? (findCondition(nested, condition) ?? findDefault(nested)) : findCondition(nested, condition);
    if (found !== undefined) return found;
  }
  return undefined;
};

/**
 * File target of a subpath for `condition` (`require` / `import`): the nested condition
 * wins over a top-level `default`, so `./protocol` resolves to its Node build.
 * @param {ExportsValue} value
 * @param {string} condition
 * @returns {string | undefined}
 */
export const resolveTarget = (value, condition) =>
  typeof value === 'string' ? value : (findCondition(value, condition) ?? findDefault(value));

/**
 * @param {string} packageName
 * @param {string} key
 * @returns {string}
 */
export const specifierOf = (packageName, key) =>
  key === '.' ? packageName : `${packageName}/${key.slice(2)}`;

/**
 * @param {string} packageName
 * @param {{ readonly [subpath: string]: ExportsValue }} exportsMap
 * @returns {{ readonly requires: readonly string[], readonly imports: readonly string[] }}
 */
export const planSubpathChecks = (packageName, exportsMap) => {
  const entries = Object.entries(exportsMap).filter(
    ([key, value]) => key.startsWith('.') && typeof value === 'object' && value !== null,
  );
  const requires = entries
    .filter(([, value]) => hasCondition(value, 'require'))
    .map(([key]) => specifierOf(packageName, key));
  const imports = entries
    .filter(
      ([, value]) =>
        hasCondition(value, 'import') || hasCondition(value, 'default') || hasCondition(value, 'browser'),
    )
    .map(([key]) => specifierOf(packageName, key));
  return Object.freeze({ requires: Object.freeze(requires), imports: Object.freeze(imports) });
};
