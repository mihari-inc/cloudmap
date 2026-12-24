// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { checkExceptions, readInstalledManifest } from './lib/license-exceptions.mjs';
import { CJS_BUNDLED_NOTICES, LICENSE_EXCEPTIONS } from './lib/license-policy.mjs';

const ROOT = join(import.meta.dirname, '..');
const CORE = join(ROOT, 'packages', 'cloudmap');
const tmpDirs: string[] = [];

type Installed = Record<string, { readonly version: string; readonly license: string }>;

/** A fake core package directory with the given installed copyleft packages. */
const fixturePackage = (installed: Installed): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudmap-exceptions-'));
  tmpDirs.push(dir);
  const deps = Object.fromEntries(Object.entries(installed).map(([n, v]) => [n, v.version]));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'core', dependencies: deps }));
  for (const [name, meta] of Object.entries(installed)) {
    mkdirSync(join(dir, 'node_modules', name), { recursive: true });
    writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, ...meta }));
  }
  return dir;
};

const goodInstall: Installed = {
  elkjs: { version: '0.12.0', license: 'EPL-2.0 OR GPL-3.0-or-later' },
  '@resvg/resvg-js': { version: '2.6.2', license: 'MPL-2.0' },
};
const goodText = ['elkjs 0.12.0', '@resvg/resvg-js 2.6.2', 'jsondiffpatch 0.7.6', 'potpack 2.1.0'].join('\n');

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('licence exceptions', () => {
  it('passes when pins, installed versions and THIRD_PARTY_LICENSES.md agree', () => {
    const dir = fixturePackage(goodInstall);
    const result = checkExceptions({ packageDir: dir, thirdPartyText: goodText });
    expect(result).toEqual({ ok: true, problems: [] });
  });

  it('fails when elkjs is bumped without touching THIRD_PARTY_LICENSES.md', () => {
    const dir = fixturePackage({
      ...goodInstall,
      elkjs: { version: '0.12.1', license: 'EPL-2.0 OR GPL-3.0-or-later' },
    });
    const result = checkExceptions({ packageDir: dir, thirdPartyText: goodText });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/elkjs/);
    expect(result.problems.join('\n')).toMatch(/0\.12\.1/);
  });

  it('fails when a bundled ESM-only dependency has no notice', () => {
    const dir = fixturePackage(goodInstall);
    const text = goodText.replace('potpack 2.1.0', '');
    const result = checkExceptions({ packageDir: dir, thirdPartyText: text });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/potpack/);
  });

  it('fails when an exception package is not installed at all', () => {
    const dir = fixturePackage({ elkjs: goodInstall.elkjs! });
    const result = checkExceptions({ packageDir: dir, thirdPartyText: goodText });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/@resvg\/resvg-js/);
  });

  it('reads an installed manifest and returns undefined when absent', () => {
    const dir = fixturePackage(goodInstall);
    expect(readInstalledManifest(dir, 'elkjs')?.version).toBe('0.12.0');
    expect(readInstalledManifest(dir, 'nope')).toBeUndefined();
  });

  it('is green against the real repository', () => {
    const text = readFileSync(join(ROOT, 'THIRD_PARTY_LICENSES.md'), 'utf8');
    const result = checkExceptions({ packageDir: CORE, thirdPartyText: text });
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(LICENSE_EXCEPTIONS).toHaveLength(2);
    expect(CJS_BUNDLED_NOTICES).toEqual(['jsondiffpatch', 'potpack']);
  });
});
