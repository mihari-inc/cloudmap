// SPDX-License-Identifier: MIT

import { ARTWORK_SOURCES, DERIVED_LICENSE, DERIVED_SOURCES, OWN_LICENSE } from './license-policy.mjs';

/**
 * The exact first line (or second line after a shebang) of a source under `license`.
 * @param {string} license
 * @returns {string}
 */
export const spdxHeader = (license) => `// SPDX-License-Identifier: ${license}`;

const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs']);
const SKIPPED_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'coverage',
  'fixtures',
  'assets',
  'vendor',
  '.pack-smoke',
]);

/**
 * The licence a repository-relative source path is under.
 * @param {string} path
 * @returns {string}
 */
export const licenseOf = (path) => ARTWORK_SOURCES[path] ?? (DERIVED_SOURCES.includes(path) ? DERIVED_LICENSE : OWN_LICENSE);

/**
 * Whether a derived source says, right under its header, that it was changed and
 * where the work it comes from is attributed.
 * @param {string} text
 * @returns {boolean}
 */
const pointsAtNotice = (text) => /^\/\/ .+ changed by Mihari; see NOTICE\.$/.test(text.split(/\r?\n/)[1] ?? '');

/**
 * @param {string} text
 * @param {string} license
 * @returns {boolean}
 */
export const hasSpdxHeader = (text, license) => {
  const lines = text.split(/\r?\n/);
  const first = lines[0] ?? '';
  const candidate = first.startsWith('#!') ? (lines[1] ?? '') : first;
  return candidate === spdxHeader(license);
};

/**
 * What the header of a source lacks, or null.
 * @param {string} path
 * @param {string} text
 * @returns {string | null}
 */
export const headerProblem = (path, text) => {
  const license = licenseOf(path);
  if (!hasSpdxHeader(text, license)) return `must start with "${spdxHeader(license)}"`;
  if (DERIVED_SOURCES.includes(path) && !pointsAtNotice(text)) {
    return 'its second line must read "// <what it derives from>, changed by Mihari; see NOTICE."';
  }
  return null;
};

/**
 * Whether a repository-relative path is a source file that must carry the header:
 * TypeScript/JavaScript under sources, tests, scripts and configs — not generated,
 * vendored or fixture files, and not declaration files.
 * @param {string} path
 * @returns {boolean}
 */
export const needsSpdxHeader = (path) => {
  const segments = path.split('/');
  if (segments.some((segment) => SKIPPED_SEGMENTS.has(segment))) return false;
  const file = segments.at(-1) ?? '';
  if (file.endsWith('.d.ts') || file.endsWith('.d.mts') || file.endsWith('.d.cts')) return false;
  const dot = file.lastIndexOf('.');
  return dot >= 0 && SOURCE_EXTENSIONS.has(file.slice(dot));
};
