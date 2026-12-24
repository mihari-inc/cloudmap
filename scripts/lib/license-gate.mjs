// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { LICENSE_ALLOWLIST, LICENSE_EXCEPTIONS, excludePackagesArg } from './license-policy.mjs';

const execFileAsync = promisify(execFile);

/**
 * Path of the checker's executable, relative to the repository root. 5.0.1
 * ships `bin/license-checker-rseidelsohn.js` (with the extension) and declares
 * Node >= 24, which is why the `licenses` CI job and `pnpm run licenses` are
 * Node 24 only; `scripts/license-check.test.ts` asserts the file exists.
 */
export const CHECKER_BIN = join(
  'node_modules',
  'license-checker-rseidelsohn',
  'bin',
  'license-checker-rseidelsohn.js',
);

const OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;
const VIOLATION_PATTERN = /not permitted by the --onlyAllow flag/;

/**
 * Builds the canonical gate command line (`licenses` CI job).
 * @param {{ readonly production: boolean, readonly start: string }} options
 * @returns {readonly string[]}
 */
export const buildGateArgs = ({ production, start }) =>
  Object.freeze([
    '--start',
    start,
    ...(production ? ['--production'] : []),
    '--onlyAllow',
    LICENSE_ALLOWLIST,
    '--excludePackages',
    excludePackagesArg(LICENSE_EXCEPTIONS),
  ]);

/**
 * @typedef {object} GateResult
 * @property {boolean} ok
 * @property {number} code
 * @property {string} stdout
 * @property {string} stderr
 * @property {readonly string[]} args
 */

/**
 * Runs the checker once. Never throws: a failing gate is a result, not an exception.
 * @param {{ readonly rootDir: string, readonly start: string, readonly production: boolean }} options
 * @returns {Promise<GateResult>}
 */
export const runLicenseGate = async ({ rootDir, start, production }) => {
  const args = buildGateArgs({ production, start });
  const bin = join(rootDir, CHECKER_BIN);
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: rootDir,
      maxBuffer: OUTPUT_LIMIT_BYTES,
    });
    const violated = VIOLATION_PATTERN.test(`${stdout}\n${stderr}`);
    return Object.freeze({ ok: !violated, code: violated ? 1 : 0, stdout, stderr, args });
  } catch (error) {
    const failure = /** @type {{ code?: unknown, stdout?: unknown, stderr?: unknown }} */ (error);
    return Object.freeze({
      ok: false,
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
      args,
    });
  }
};
