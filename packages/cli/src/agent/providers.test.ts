// SPDX-License-Identifier: MIT
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CliError } from '../errors.js';
import { tempDir } from '../testing.js';
import {
  E_PROVIDER_ADAPTER_MISSING,
  E_PROVIDER_NOT_INSTALLED,
  PROVIDER_ADAPTERS,
  PROVIDER_NAMES,
  PROVIDER_PACKAGES,
  isProviderName,
  loadProviderModule,
  providerExport,
} from './providers.js';

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

const missing = (): Promise<unknown> => {
  const error = new Error("Cannot find package '@mihari/cloudmap-aws'");
  return Promise.reject(Object.assign(error, { code: 'ERR_MODULE_NOT_FOUND' }));
};

/** The workspace's `packages/` directory, which holds one directory per package. */
const WORKSPACE = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Every `@mihari/cloudmap-*` package in the workspace that is not the CLI.
 *
 * A provider package is exactly that: the core is `@mihari/cloudmap`, the CLI is
 * `@mihari/cloudmap-cli`, and everything else with that prefix exists to discover
 * one cloud. Reading the set off disk rather than restating it is the point --
 * a provider package added without a line in `PROVIDER_PACKAGES` is a module
 * with no production caller, which has now happened four times in this project.
 */
const providerPackagesOnDisk = (): readonly string[] =>
  readdirSync(WORKSPACE, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(WORKSPACE, entry.name, 'package.json'))
    .filter((file) => existsSync(file))
    .map((file) => (JSON.parse(readFileSync(file, 'utf8')) as { readonly name?: string }).name ?? '')
    .filter((name) => name.startsWith('@mihari/cloudmap-') && name !== '@mihari/cloudmap-cli')
    .sort();

describe('provider packages', () => {
  it('names the four optional packages', () => {
    expect([...PROVIDER_NAMES]).toEqual(['k8s', 'aws', 'azure', 'gcp']);
    expect(PROVIDER_PACKAGES.aws).toBe('@mihari/cloudmap-aws');
    expect(PROVIDER_PACKAGES.k8s).toBe('@mihari/cloudmap-k8s');
    expect(PROVIDER_PACKAGES.azure).toBe('@mihari/cloudmap-azure');
    expect(PROVIDER_PACKAGES.gcp).toBe('@mihari/cloudmap-gcp');
    expect(isProviderName('aws')).toBe(true);
    expect(isProviderName('gcp')).toBe(true);
    expect(isProviderName('oracle')).toBe(false);
  });

  it('cannot drift from the provider packages the workspace actually ships', () => {
    // The assertion that stops a fifth "module with no production caller": ship a
    // provider package, and the CLI must name it here or this test goes red.
    expect([...PROVIDER_NAMES].map((name) => PROVIDER_PACKAGES[name]).sort()).toEqual(providerPackagesOnDisk());
  });

  it('names an adapter export each provider package actually has', () => {
    // The other half of the seam: `PROVIDER_NAMES` can list a package that
    // exists while the CLI asks it for a function it never exported, which fails
    // only on a live run. The public surface is `src/index.ts`, so read it.
    for (const name of PROVIDER_NAMES) {
      const directory = readdirSync(WORKSPACE, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(WORKSPACE, entry.name))
        .find(
          (dir) =>
            existsSync(join(dir, 'package.json')) &&
            (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { readonly name?: string }).name === PROVIDER_PACKAGES[name],
        );
      expect(directory, `no directory publishes ${PROVIDER_PACKAGES[name]}`).toBeDefined();
      const surface = readFileSync(join(String(directory), 'src', 'index.ts'), 'utf8');
      expect(surface, `${PROVIDER_PACKAGES[name]} must export ${PROVIDER_ADAPTERS[name]}`).toContain(PROVIDER_ADAPTERS[name]);
    }
  });

  it('declares one distinct package and one adapter export per provider', () => {
    const packages = PROVIDER_NAMES.map((name) => PROVIDER_PACKAGES[name]);
    expect(new Set(packages).size).toBe(PROVIDER_NAMES.length);
    for (const name of PROVIDER_NAMES) {
      expect(PROVIDER_ADAPTERS[name]).toMatch(/^[a-z][A-Za-z]+$/);
    }
  });
});

describe('loadProviderModule', () => {
  it('turns a missing optional package into an install hint, not a crash', async () => {
    const error = await loadProviderModule('aws', { load: missing }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe(E_PROVIDER_NOT_INSTALLED);
    expect((error as CliError).message).toContain('npm i @mihari/cloudmap-aws');
    expect((error as CliError).message).not.toMatch(/ERR_MODULE_NOT_FOUND/);
  });

  it('never disguises a real failure inside the provider package as a missing install', async () => {
    const boom = new Error('the provider package threw on import');
    const error = await loadProviderModule('aws', { load: () => Promise.reject(boom) }).catch((thrown: unknown) => thrown);
    expect(error).toBe(boom);
  });

  it('loads an adapter module named by --provider-module, from a path', async () => {
    const file = join(temp.path, 'adapter.mjs');
    await writeFile(file, 'export const createAwsApi = () => ({ send: async () => ({}) });\n', 'utf8');
    const loaded = await loadProviderModule('aws', { specifier: file });
    expect(typeof loaded.createAwsApi).toBe('function');
  });
});

describe('providerExport', () => {
  it('returns the export when the module has it', () => {
    const send = (): void => undefined;
    expect(providerExport<typeof send>({ createAwsApi: send }, 'createAwsApi', 'aws')).toBe(send);
  });

  it('names the missing adapter export and the package that must provide it', () => {
    let caught: unknown;
    try {
      providerExport({}, 'createAwsApi', 'aws');
    } catch (error) {
      caught = error;
    }
    expect((caught as CliError).code).toBe(E_PROVIDER_ADAPTER_MISSING);
    expect((caught as CliError).message).toContain('createAwsApi');
    expect((caught as CliError).message).toContain('@mihari/cloudmap-aws');
  });
});
