// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CJS_BUNDLED_NOTICES, LICENSE_EXCEPTIONS } from './license-policy.mjs';

/**
 * @typedef {{ readonly name?: string, readonly version?: string, readonly license?: string }} Manifest
 */

/**
 * Reads the manifest of a package installed under `packageDir/node_modules`.
 * @param {string} packageDir
 * @param {string} name
 * @returns {Manifest | undefined}
 */
export const readInstalledManifest = (packageDir, name) => {
  const file = join(packageDir, 'node_modules', name, 'package.json');
  if (!existsSync(file)) return undefined;
  return /** @type {Manifest} */ (JSON.parse(readFileSync(file, 'utf8')));
};

/**
 * @param {import('./license-policy.mjs').LicenseException} exception
 * @param {Manifest | undefined} installed
 * @param {string} thirdPartyText
 * @returns {readonly string[]}
 */
const exceptionProblems = (exception, installed, thirdPartyText) => {
  const { name, version, spdx } = exception;
  if (installed === undefined) return [`${name}: not installed (expected ${name}@${version})`];
  const problems = [];
  if (installed.version !== version) {
    problems.push(
      `${name}: installed ${installed.version}, the pinned exception is ${version} — ` +
        'update the pin, THIRD_PARTY_LICENSES.md and scripts/lib/license-policy.mjs together',
    );
  }
  if (!(installed.license ?? '').includes(spdx)) {
    problems.push(`${name}: declared licence "${installed.license}" no longer offers ${spdx}`);
  }
  if (!thirdPartyText.includes(`${name} ${version}`)) {
    problems.push(`${name} ${version}: not named in THIRD_PARTY_LICENSES.md`);
  }
  return problems;
};

/**
 * @param {string} name
 * @param {Manifest | undefined} installed
 * @param {string} thirdPartyText
 * @returns {readonly string[]}
 */
const bundledProblems = (name, installed, thirdPartyText) => {
  if (!thirdPartyText.includes(name)) {
    return [`${name}: bundled into the CJS artefacts but has no notice in THIRD_PARTY_LICENSES.md`];
  }
  if (installed?.version !== undefined && !thirdPartyText.includes(`${name} ${installed.version}`)) {
    return [`${name} ${installed.version}: THIRD_PARTY_LICENSES.md names another version`];
  }
  return [];
};

/**
 * Asserts that the copyleft exceptions resolve to their pinned versions and that
 * they, plus the CJS-bundled permissive works, are named in THIRD_PARTY_LICENSES.md.
 * @param {{ readonly packageDir: string, readonly thirdPartyText: string }} options
 * @returns {{ readonly ok: boolean, readonly problems: readonly string[] }}
 */
export const checkExceptions = ({ packageDir, thirdPartyText }) => {
  const problems = [
    ...LICENSE_EXCEPTIONS.flatMap((exception) =>
      exceptionProblems(exception, readInstalledManifest(packageDir, exception.name), thirdPartyText),
    ),
    ...CJS_BUNDLED_NOTICES.flatMap((name) =>
      bundledProblems(name, readInstalledManifest(packageDir, name), thirdPartyText),
    ),
  ];
  return Object.freeze({ ok: problems.length === 0, problems: Object.freeze(problems) });
};
