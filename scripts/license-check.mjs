#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Licence gate of the published packages.
 *
 * Blocking: the canonical `licenses` job command on the production tree of each
 * workspace package. Non-blocking: the same command without `--production`,
 * reported for information only (dev tooling is never shipped).
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runLicenseGate } from './lib/license-gate.mjs';
import { LICENSE_ALLOWLIST, WORKSPACE_PACKAGES } from './lib/license-policy.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** @returns {string | undefined} */
const allowlistDrift = () => {
  const fromCi = process.env['CLOUDMAP_LICENSE_ALLOWLIST'];
  if (fromCi === undefined || fromCi === LICENSE_ALLOWLIST) return undefined;
  return `CLOUDMAP_LICENSE_ALLOWLIST differs from scripts/lib/license-policy.mjs:\n  ci:     ${fromCi}\n  policy: ${LICENSE_ALLOWLIST}`;
};

/**
 * @param {string} label
 * @param {import('./lib/license-gate.mjs').GateResult} result
 * @param {boolean} blocking
 */
const report = (label, result, blocking) => {
  const status = result.ok ? 'ok' : blocking ? 'FAIL' : 'report';
  console.log(`[${status}] ${label}`);
  if (!result.ok) console.log(`${result.stdout}${result.stderr}`.trim().split('\n').map((l) => `    ${l}`).join('\n'));
};

const main = async () => {
  const drift = allowlistDrift();
  if (drift !== undefined) {
    console.error(drift);
    return 1;
  }
  const targets = WORKSPACE_PACKAGES.map((name) => ({ label: `packages/${name}`, start: join(rootDir, 'packages', name) }));
  const blocking = await Promise.all(
    targets.map(async (t) => ({ ...t, result: await runLicenseGate({ rootDir, start: t.start, production: true }) })),
  );
  for (const t of blocking) report(`${t.label} (production tree, blocking)`, t.result, true);
  const dev = await Promise.all(
    [{ label: 'root', start: rootDir }, ...targets].map(async (t) => ({
      ...t,
      result: await runLicenseGate({ rootDir, start: t.start, production: false }),
    })),
  );
  for (const t of dev) report(`${t.label} (dev tree, non-blocking)`, t.result, false);
  return blocking.every((t) => t.result.ok) ? 0 : 1;
};

process.exitCode = await main();
