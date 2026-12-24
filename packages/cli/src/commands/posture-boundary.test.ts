// SPDX-License-Identifier: MIT
/**
 * The CLI half of the posture boundary: the scanner is the customer's to install and the
 * customer's to run, and this command is the only place a binary is executed.
 *
 * The app-side twin of this scan is
 * `apps/platform/src/worker/security/posture-tools-policy.spec.ts`, which proves the other
 * half: Prowler never runs inside Mihari's worker. Both exist because the tempting change
 * is small and local — "just fetch the release, it is only a curl" — and the cost is not:
 * a product that downloads and runs a third party's binary for its customers owns that
 * binary's supply chain, and a product that scans a customer's cloud from its own worker
 * has to hold their credentials.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const source = (file: string): string => readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');

const strippedCode = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const FORBIDDEN: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/\bfetch\s*\(/, 'fetches something over the network'],
  [/https?:\/\//, 'carries a URL, and a URL in a tool runner is a download waiting to happen'],
  [/\b(curl|wget|pipx?\s+install|brew\s+install|go\s+install)\b/, 'shells out to an installer'],
  [/\.tar\.gz|\.zip\b|createGunzip|extract\(/, 'unpacks an archive'],
  [/\.aws\b|\.kube\b|\.config\/gcloud/, 'reads a credential file of its own accord'],
  [/AWS_SECRET|AZURE_CLIENT_SECRET|GOOGLE_APPLICATION_CREDENTIALS/, 'names a credential it has no business reading'],
]);

const violationsOf = (file: string, text: string): readonly string[] =>
  FORBIDDEN.filter(([pattern]) => pattern.test(strippedCode(text))).map(([, reason]) => `${file} ${reason}`);

describe('cloudmap posture downloads nothing and holds no credential', () => {
  it('flags a fabricated offender, so the scan is known to have teeth', () => {
    const offender = 'const bin = await fetch("https://example.invalid/prowler.tar.gz");';
    expect(violationsOf('fabricated.ts', offender)).toEqual([
      'fabricated.ts fetches something over the network',
      'fabricated.ts carries a URL, and a URL in a tool runner is a download waiting to happen',
      'fabricated.ts unpacks an archive',
    ]);
  });

  it('finds nothing in the command', () => {
    const violations = violationsOf('./posture.ts', source('./posture.ts'));
    expect(violations, `Offending: ${violations.join(', ')}`).toEqual([]);
  });

  it('verifies the binary against the manifest BEFORE it executes anything', () => {
    const text = strippedCode(source('./posture.ts'));
    const resolved = text.indexOf('resolveTool(');
    const executed = text.indexOf('runScanner(');
    expect(resolved).toBeGreaterThan(-1);
    expect(executed).toBeGreaterThan(-1);
    // The order in the source is the order at run time: nothing is spawned before the check.
    expect(resolved).toBeLessThan(executed);
  });

  it('spawns through execFile, so a path can never become a shell command', () => {
    const text = strippedCode(source('./posture.ts'));
    expect(text).toContain("execFile");
    expect(text).not.toMatch(/\bexec\s*\(|\bspawn\s*\(|shell:\s*true/);
  });
});
