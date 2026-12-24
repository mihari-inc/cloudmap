// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { PROVIDER_NAMES, PROVIDER_PACKAGES } from '../agent/providers.js';
import { runCli } from '../testing.js';

describe('cloudmap doctor', () => {
  it('exits 0 even though every optional binary and provider package is missing', async () => {
    const result = await runCli(['doctor'], { env: { PATH: '/nonexistent-cloudmap-doctor-path' } });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(process.versions.node);
    expect(result.stdout).toMatch(/hcl2json/);
    expect(result.stdout).toMatch(/not installed/);
  });

  it('states the Node version the package itself requires', async () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      readonly engines: { readonly node: string };
    };
    const result = await runCli(['doctor']);
    expect(result.stdout).toContain(`requires ${manifest.engines.node}`);
  });

  it('reports every optional provider package without failing', async () => {
    const result = await runCli(['doctor']);
    expect(result.exitCode).toBe(0);
    // doctor is where an operator looks to find out why "discover <provider>"
    // asked them to install something, so it must list all four packages.
    for (const name of PROVIDER_NAMES) {
      expect(result.stdout).toContain(PROVIDER_PACKAGES[name]);
      expect(result.stdout).toContain(`discover ${name}`);
    }
  });

  it('reports hcl2json as UNVERIFIED while the manifest pins no sha256 for this platform', async () => {
    // The manifest ships with empty digests on purpose: pinning them needs a real download
    // from a third party, which is a maintainer's action. Until then the tool is unverified and
    // `import hcl` refuses to execute it without an explicit opt-out.
    const result = await runCli(['doctor']);
    expect(result.stdout).toMatch(/hcl2json.*unverified/i);
    expect(result.stdout).toMatch(/--allow-unverified-tool/);
  });

  it('names the tools manifest it read', async () => {
    const result = await runCli(['doctor']);
    expect(result.stdout).toMatch(/tools\.manifest\.json/);
  });
});
