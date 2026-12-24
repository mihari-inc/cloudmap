// SPDX-License-Identifier: MIT
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CHECKER_BIN, buildGateArgs, runLicenseGate } from './lib/license-gate.mjs';
import { LICENSE_ALLOWLIST, LICENSE_EXCEPTIONS, excludePackagesArg } from './lib/license-policy.mjs';

const ROOT = join(import.meta.dirname, '..');
const CANONICAL_ALLOWLIST =
  'Apache-2.0;MIT;ISC;BSD-2-Clause;BSD-3-Clause;0BSD;Unlicense;CC0-1.0;(MIT OR CC0-1.0);Python-2.0';

const tmpDirs: string[] = [];

/** Builds a throwaway (MIT) project with one installed production dependency. */
const fixtureProject = (depName: string, license: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudmap-license-'));
  tmpDirs.push(dir);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      version: '1.0.0',
      license: 'MIT',
      dependencies: { [depName]: '1.0.0' },
    }),
  );
  mkdirSync(join(dir, 'node_modules', depName), { recursive: true });
  writeFileSync(
    join(dir, 'node_modules', depName, 'package.json'),
    JSON.stringify({ name: depName, version: '1.0.0', license }),
  );
  return dir;
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('licence policy', () => {
  it('is the canonical allowlist string, verbatim', () => {
    expect(LICENSE_ALLOWLIST).toBe(CANONICAL_ALLOWLIST);
  });

  it('names exactly the two copyleft exceptions at their pinned versions', () => {
    expect(excludePackagesArg(LICENSE_EXCEPTIONS)).toBe('elkjs@0.12.0;@resvg/resvg-js@2.6.2');
  });

  it('builds the canonical production gate command line', () => {
    expect(buildGateArgs({ production: true, start: '/x' })).toEqual([
      '--start',
      '/x',
      '--production',
      '--onlyAllow',
      CANONICAL_ALLOWLIST,
      '--excludePackages',
      'elkjs@0.12.0;@resvg/resvg-js@2.6.2',
    ]);
    expect(buildGateArgs({ production: false, start: '/x' })).not.toContain('--production');
  });
});

describe('licence gate (runs the real checker)', () => {
  it('fails when a fixture package.json adds a GPL-3.0 dependency', async () => {
    const dir = fixtureProject('fake-copyleft', 'GPL-3.0');
    const result = await runLicenseGate({ rootDir: ROOT, start: dir, production: true });
    expect(result.ok).toBe(false);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/GPL-3\.0|fake-copyleft/);
  });

  it('passes a fixture with stream-buffers (Unlicense)', async () => {
    const dir = fixtureProject('stream-buffers', 'Unlicense');
    const result = await runLicenseGate({ rootDir: ROOT, start: dir, production: true });
    expect(result.ok).toBe(true);
  });
});

describe('licence checker pin', () => {
  it('pins license-checker-rseidelsohn 5.0.1 (the Node 24 `licenses` job) and CHECKER_BIN is its installed binary', () => {
    const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      readonly devDependencies: Readonly<Record<string, string>>;
    };
    expect(root.devDependencies['license-checker-rseidelsohn']).toBe('5.0.1');
    expect(existsSync(join(ROOT, CHECKER_BIN))).toBe(true);
  });
});
