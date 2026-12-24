// SPDX-License-Identifier: MIT

/**
 * `discover` as a process: the optional provider packages are absent from this
 * installation, so what an operator sees when they ask for one is part of the
 * contract, and a stand-in adapter proves the rest of the pipeline.
 */
import { readFileSync } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { validateSnapshot } from '@mihari/cloudmap';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PROVIDER_NAMES, PROVIDER_PACKAGES } from '../agent/providers.js';
import { run } from '../index.js';
import type { CliIo } from '../io.js';
import { fixture, runCli, startFakeIngest, tempDir } from '../testing.js';
import type { FakeIngest, IngestResponder } from '../testing.js';

const TOKEN = 'mih_ingest_test_token';
const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
const SOURCE_ID = 'src-1';
/** The fixture estate carries one `denied` coverage row. */
const EXIT_PARTIAL = 2;
const EXIT_AUTH = 4;
const EXIT_REFUSED = 5;

const CONFIG = {
  fullIntervalMin: 60,
  deltaIntervalSec: 30,
  excludedKinds: [],
  maxResources: 5000,
  scopeStatus: 'active',
} as const;

const ok: IngestResponder = (request) =>
  request.route === 'snapshots'
    ? { status: 202, body: { sourceId: SOURCE_ID, accepted: true, lastSeq: 1, config: CONFIG } }
    : { status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } };

let temp: Awaited<ReturnType<typeof tempDir>>;
let ingest: FakeIngest | undefined;
let snapshot: string;
let calls: string;

beforeEach(async () => {
  temp = await tempDir();
  snapshot = join(temp.path, 'estate.json');
  calls = join(temp.path, 'calls.log');
  await copyFile(fixture('snapshots/aws-small.json'), snapshot);
});
afterEach(async () => {
  await ingest?.close();
  ingest = undefined;
  await temp.cleanup();
});

/** An adapter module shaped exactly as the CLI expects a provider package to be. */
const adapter = async (simulation: string | undefined): Promise<string> => {
  const file = join(temp.path, 'adapter.mjs');
  await writeFile(
    file,
    `import { appendFileSync, readFileSync } from 'node:fs';
const record = (name) => appendFileSync(${JSON.stringify(calls)}, name + '\\n');
export const createAwsApi = () => { record('createAwsApi'); return { send: async () => ({}) }; };
export const createKubeSource = () => { record('createKubeSource'); return { kind: 'source' }; };
export const createCollector = () => ({
  start: async () => record('start'),
  stop: async () => record('stop'),
  snapshot: async () => JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8')),
});
export const scanAws = async () => {
  record('scanAws');
  return { snapshot: JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8')), status: 'partial' };
};
${simulation ?? ''}
`,
    'utf8',
  );
  return file;
};

/** An Azure provider package: the ambient-credential transport plus one discovery pass. */
const azureAdapter = async (): Promise<string> => {
  const file = join(temp.path, 'azure-adapter.mjs');
  await writeFile(
    file,
    `import { appendFileSync, readFileSync } from 'node:fs';
const record = (name) => appendFileSync(${JSON.stringify(calls)}, name + '\\n');
export const createAzureTransport = async () => { record('createAzureTransport'); return { kind: 'transport' }; };
export const discover = async (transport, subscriptions) => {
  record('discover:' + subscriptions.join('+'));
  return JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8'));
};
`,
    'utf8',
  );
  return file;
};

/** A Google Cloud provider package: the CAI source, one pass, and the snapshot build. */
const gcpAdapter = async (): Promise<string> => {
  const file = join(temp.path, 'gcp-adapter.mjs');
  await writeFile(
    file,
    `import { appendFileSync, readFileSync } from 'node:fs';
const record = (name) => appendFileSync(${JSON.stringify(calls)}, name + '\\n');
export const createCaiSource = async () => { record('createCaiSource'); return { kind: 'cai' }; };
export const discover = async (source, options) => {
  record('discover:' + options.scope);
  return { assets: [], coverage: [] };
};
export const buildSnapshot = async () => {
  record('buildSnapshot');
  return JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8'));
};
`,
    'utf8',
  );
  return file;
};

const recorded = async (): Promise<readonly string[]> => (await readFile(calls, 'utf8').catch(() => '')).split('\n').filter((name) => name !== '');

describe('cloudmap discover', () => {
  // None of the four optional packages is installed next to this CLI, so every
  // provider must degrade the same way: the one line that fixes it, never a
  // module-resolution stack trace, and never "unknown provider" for a provider
  // the product ships.
  for (const provider of PROVIDER_NAMES) {
    it(`recognises "${provider}" and asks for its package instead of crashing`, async () => {
      const result = await runCli(['discover', provider]);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).not.toMatch(/unknown provider/);
      expect(result.stderr).toContain(`npm i ${PROVIDER_PACKAGES[provider]}`);
      expect(result.stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|node_modules|\n\s+at /);
    });
  }

  it('lists every provider in the usage of the positional', async () => {
    const result = await runCli(['discover', '--help']);
    for (const provider of PROVIDER_NAMES) expect(result.stdout).toContain(provider);
  });

  it('discovers an Azure estate from the subscriptions the deploy module puts in the environment', async () => {
    // The Azure Container Apps job sets $CLOUDMAP_AZURE_SUBSCRIPTIONS and nothing
    // else: that variable has to reach the provider or the job cannot run.
    const out = join(temp.path, 'azure.json');
    const result = await runCli(['discover', 'azure', '--provider-module', await azureAdapter(), '-o', out], {
      env: { CLOUDMAP_AZURE_SUBSCRIPTIONS: 'sub-a, sub-b' },
    });

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const written = JSON.parse(await readFile(out, 'utf8')) as unknown;
    expect(() => validateSnapshot(written)).not.toThrow();
    expect(await recorded()).toEqual(['createAzureTransport', 'discover:sub-a+sub-b']);
    expect(result.stderr).toMatch(/azure subscriptions \(2\)/);
  });

  it('tells the operator which flag an Azure discovery is missing', async () => {
    const result = await runCli(['discover', 'azure', '--provider-module', await azureAdapter()]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--subscriptions/);
  });

  it('discovers a Google Cloud estate from the scope the Cloud Run job sets', async () => {
    const out = join(temp.path, 'gcp.json');
    const result = await runCli(['discover', 'gcp', '--provider-module', await gcpAdapter(), '-o', out], {
      env: { CLOUDMAP_SCOPE: 'organizations/700100200300' },
    });

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const written = JSON.parse(await readFile(out, 'utf8')) as unknown;
    expect(() => validateSnapshot(written)).not.toThrow();
    expect(await recorded()).toEqual(['createCaiSource', 'discover:organizations/700100200300', 'buildSnapshot']);
  });

  it('tells the operator what a Google Cloud scope looks like when none was given', async () => {
    const result = await runCli(['discover', 'gcp', '--provider-module', await gcpAdapter()]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/organizations\//);
  });

  it('names an unknown provider rather than guessing', async () => {
    const result = await runCli(['discover', 'oracle']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/unknown provider "oracle"/);
    for (const provider of PROVIDER_NAMES) expect(result.stderr).toContain(provider);
  });

  it('writes a valid snapshot and reports partial coverage with exit 2', async () => {
    const out = join(temp.path, 'out.json');
    const result = await runCli(['discover', 'k8s', '--provider-module', await adapter(undefined), '-o', out]);

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const written = JSON.parse(await readFile(out, 'utf8')) as unknown;
    expect(() => validateSnapshot(written)).not.toThrow();
    expect(result.stderr).toMatch(/coverage partial/);
    expect(result.stderr).toMatch(/iam.*denied/);
    expect(await recorded()).toEqual(['createKubeSource', 'start', 'stop']);
  });

  it('pushes what it discovered, hello first, when asked to', async () => {
    ingest = await startFakeIngest(ok);
    const result = await runCli(
      ['discover', 'aws', '--provider-module', await adapter(undefined), '--push', '--url', ingest.url],
      { env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED } },
    );

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const routes = ingest.requests.map((request) => request.route);
    expect(routes.indexOf('hello')).toBeLessThan(routes.indexOf('snapshots'));
    expect(result.stdout).toMatch(/Fingerprint: [A-Z2-7]{4}/);
    expect(`${result.stdout}${result.stderr}`).not.toContain(SEED);
    // The estate is read once, not once per consumer.
    expect((await recorded()).filter((name) => name === 'scanAws')).toHaveLength(1);
  });

  it('refuses to discover with credentials that may write, before any inventory call', async () => {
    const simulation = `export const simulatePrincipalPolicy = async () => {
  record('simulate');
  return { EvaluationResults: [{ EvalActionName: 'iam:PassRole', EvalDecision: 'allowed', EvalResourceName: '*' }] };
};`;
    const result = await runCli(['discover', 'aws', '--provider-module', await adapter(simulation), '--scope', 'account']);

    expect(result.exitCode).toBe(EXIT_AUTH);
    expect(result.stderr).toMatch(/iam:PassRole/);
    expect(await recorded()).not.toContain('scanAws');
  });

  it('runs anyway when the operator accepts the excess, and says so', async () => {
    const simulation = `export const simulatePrincipalPolicy = async () => ({
  EvaluationResults: [{ EvalActionName: 'iam:PassRole', EvalDecision: 'allowed', EvalResourceName: '*' }],
});`;
    const result = await runCli([
      'discover',
      'aws',
      '--provider-module',
      await adapter(simulation),
      '--scope',
      'account',
      '--i-accept-excess-permissions',
    ]);

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    expect(result.stderr).toMatch(/i-accept-excess-permissions/);
    expect(await recorded()).toContain('scanAws');
  });

});

describe('cloudmap discover, in process', () => {
  const capture = (): { readonly io: CliIo; readonly text: () => string } => {
    let text = '';
    return {
      io: {
        write: (chunk) => {
          text += chunk;
        },
        writeErr: (chunk) => {
          text += chunk;
        },
      },
      text: () => text,
    };
  };

  it('writes the snapshot, then pushes it, under one exit code', async () => {
    ingest = await startFakeIngest(ok);
    const out = join(temp.path, 'inproc.json');
    const io = capture();
    const previous = { token: process.env.CLOUDMAP_TOKEN, key: process.env.CLOUDMAP_AGENT_KEY };
    process.env.CLOUDMAP_TOKEN = TOKEN;
    process.env.CLOUDMAP_AGENT_KEY = SEED;
    try {
      const code = await run(
        ['discover', 'aws', '--provider-module', await adapter(undefined), '--push', '--url', ingest.url, '-o', out],
        io.io,
      );
      expect(code).toBe(EXIT_PARTIAL);
      expect(() => validateSnapshot(JSON.parse(readFileSync(out, 'utf8')) as unknown)).not.toThrow();
      expect(ingest.on('snapshots')).toHaveLength(1);
      expect(io.text()).not.toContain(SEED);
    } finally {
      process.env.CLOUDMAP_TOKEN = previous.token;
      process.env.CLOUDMAP_AGENT_KEY = previous.key;
    }
  });

  it.each([
    [409, 'AGENT_KEY_MISMATCH'],
    [429, 'RATE_LIMITED'],
  ] as const)('reports a push the server did not take (%i %s), and still writes what it discovered', async (status, code) => {
    ingest = await startFakeIngest((request, earlier) =>
      request.route === 'hello' ? { status, body: { error: { code, message: 'not taken' } } } : ok(request, earlier),
    );
    const out = join(temp.path, 'inproc.json');
    const io = capture();
    const previous = { token: process.env.CLOUDMAP_TOKEN, key: process.env.CLOUDMAP_AGENT_KEY };
    process.env.CLOUDMAP_TOKEN = TOKEN;
    process.env.CLOUDMAP_AGENT_KEY = SEED;
    try {
      const exitCode = await run(
        ['discover', 'aws', '--provider-module', await adapter(undefined), '--push', '--url', ingest.url, '-o', out],
        io.io,
      );
      expect(exitCode).toBe(EXIT_REFUSED);
      expect(ingest.on('snapshots')).toHaveLength(0);
      expect(() => validateSnapshot(JSON.parse(readFileSync(out, 'utf8')) as unknown)).not.toThrow();
      // It ends here: it must not say that it is waiting.
      expect(io.text()).not.toMatch(/waiting/i);
    } finally {
      process.env.CLOUDMAP_TOKEN = previous.token;
      process.env.CLOUDMAP_AGENT_KEY = previous.key;
    }
  });

  it('refuses a token given as a command-line value before it opens anything', async () => {
    const io = capture();
    const code = await run(['discover', 'aws', '--token', 'super-secret'], io.io);
    expect(code).not.toBe(0);
    expect(io.text()).not.toContain('super-secret');
    expect(await recorded()).toEqual([]);
  });
});
