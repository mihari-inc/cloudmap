// SPDX-License-Identifier: MIT

/**
 * The agent as an operator runs it: a real process, a real ingest endpoint on
 * 127.0.0.1, and the two secrets it holds grepped for in everything it wrote.
 */
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { fingerprint, headersFromWire, verifyRotation } from '@mihari/cloudmap/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { run } from '../index.js';
import type { CliIo } from '../io.js';
import { fixture, runCli, startFakeIngest, tempDir } from '../testing.js';
import type { FakeIngest, IngestResponder } from '../testing.js';

const TOKEN = 'mih_ingest_test_token';
const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
const PUBLIC_KEY = 'lx9T3E7HrsRsPJJMqss0tyJzBexJSil002O8/msopCY=';
const SOURCE_ID = 'src-1';
/** Planted in the snapshot the `file` source re-reads; it must never reach the wire. */
const PLANTED_SECRET = 'hunter2-hunter2-hunter2-hunter2';

/** The fixture estate has one `denied` coverage row, so every run is exit 2 by the table. */
const EXIT_PARTIAL = 2;
const EXIT_AUTH = 4;

const CONFIG = {
  fullIntervalMin: 60,
  deltaIntervalSec: 30,
  excludedKinds: [],
  maxResources: 5000,
  scopeStatus: 'active',
} as const;

const ok: IngestResponder = (request) =>
  request.route === 'snapshots' || request.route === 'imports'
    ? { status: 202, body: { sourceId: SOURCE_ID, accepted: true, lastSeq: 1, config: CONFIG } }
    : { status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } };

let ingest: FakeIngest | undefined;
let temp: Awaited<ReturnType<typeof tempDir>>;
let snapshot: string;

beforeEach(async () => {
  temp = await tempDir();
  snapshot = join(temp.path, 'estate.json');
  await copyFile(fixture('snapshots/aws-small.json'), snapshot);
});
afterEach(async () => {
  await ingest?.close();
  ingest = undefined;
  await temp.cleanup();
});

const agent = async (extra: readonly string[], env: Record<string, string | undefined> = {}) =>
  await runCli(['agent', '--source', 'file', '--file', snapshot, '--url', ingest?.url ?? '', ...extra], {
    env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED, ...env },
  });

describe('cloudmap agent', () => {
  it('says hello before its first snapshot and pushes one signed envelope', async () => {
    ingest = await startFakeIngest(ok);
    const result = await agent(['--once']);

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const routes = ingest.requests.map((request) => request.route);
    expect(routes.indexOf('hello')).toBeLessThan(routes.indexOf('snapshots'));

    const [chunk] = ingest.on('snapshots');
    expect(chunk?.headers['content-encoding']).toBe('gzip');
    const headers = headersFromWire((name) => chunk?.headers[name.toLowerCase()]);
    expect(headers.agent).toBe(await fingerprint(headers.publicKey));
    expect(headers.publicKey).toBe(PUBLIC_KEY);
  });

  it('never writes the key material, on any stream, at any point', async () => {
    ingest = await startFakeIngest(ok);
    const result = await agent(['--max-cycles', '2']);
    const everything = `${result.stdout}${result.stderr}`;
    expect(everything).not.toContain(SEED);
    expect(everything).not.toContain(TOKEN);
    expect(everything).toMatch(/Fingerprint:/);
    expect(JSON.stringify(ingest.requests.map((request) => request.headers))).not.toContain(SEED);
  });

  it('refuses a signing key passed on the command line, where ps would read it', async () => {
    ingest = await startFakeIngest(ok);
    const result = await agent(['--once', '--key', SEED]);
    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toContain(SEED);
    expect(ingest.requests).toHaveLength(0);
  });

  it('writes nothing a second time when the estate has not changed', async () => {
    // `retryAfterSec: 0` is the server telling the agent to come straight back.
    const brisk = { ...CONFIG, retryAfterSec: 0 };
    ingest = await startFakeIngest((request) =>
      request.route === 'snapshots'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: true, config: brisk } }
        : { status: 200, body: { sourceId: SOURCE_ID, config: brisk } },
    );
    const result = await agent(['--max-cycles', '2']);
    expect(result.exitCode).toBe(EXIT_PARTIAL);
    expect(ingest.on('snapshots')).toHaveLength(1);
    expect(ingest.on('heartbeat')).toHaveLength(1);
  });

  it('prints the fingerprint and stops discovering while the scope is pending', async () => {
    ingest = await startFakeIngest((request) =>
      request.route === 'hello'
        ? { status: 202, body: { sourceId: SOURCE_ID, accepted: false, config: { ...CONFIG, scopeStatus: 'pending', retryAfterSec: 0 } } }
        : { status: 200, body: { sourceId: SOURCE_ID, config: { ...CONFIG, scopeStatus: 'pending', retryAfterSec: 0 } } },
    );
    const result = await agent(['--max-cycles', '2']);
    expect(result.stdout).toMatch(/Fingerprint: [A-Z2-7]{4}(-[A-Z2-7]{4}){7}/);
    expect(ingest.on('snapshots')).toHaveLength(0);
  });

  it('generates and reuses a 0600 key file when no key variable is set', async () => {
    ingest = await startFakeIngest(ok);
    const keyFile = join(temp.path, 'agent.key');
    const first = await agent(['--once', '--key-file', keyFile], { CLOUDMAP_AGENT_KEY: undefined });
    expect(first.exitCode).toBe(EXIT_PARTIAL);
    expect((await stat(keyFile)).mode & 0o777).toBe(0o600);

    const printed = /Fingerprint:\s+(\S+)/.exec(first.stdout)?.[1];
    const second = await agent(['--once', '--key-file', keyFile], { CLOUDMAP_AGENT_KEY: undefined });
    expect(/Fingerprint:\s+(\S+)/.exec(second.stdout)?.[1]).toBe(printed);
    expect(`${second.stdout}${second.stderr}`).not.toContain((await readFile(keyFile, 'utf8')).trim());
  });

  it('keeps its key in the Secret it is told about, and says so when it is not in a pod to reach one', async () => {
    ingest = await startFakeIngest(ok);
    const keyFile = join(temp.path, 'agent.key');
    const result = await agent(['--once', '--key-file', keyFile], {
      CLOUDMAP_AGENT_KEY: undefined,
      CLOUDMAP_KEY_SECRET: 'release-cloudmap-agent-key',
      KUBERNETES_SERVICE_HOST: undefined,
    });

    expect(result.exitCode).toBe(EXIT_AUTH);
    expect(result.stderr).toMatch(/CLOUDMAP_KEY_SECRET.*not running in a pod/);
    // It did not fall back to a file the pod's next start would not find.
    await expect(stat(keyFile)).rejects.toThrow();
    expect(ingest.requests).toHaveLength(0);
  });

  it('rotates its key with two signatures, and keeps the new one', async () => {
    ingest = await startFakeIngest(ok);
    const keyFile = join(temp.path, 'agent.key');
    await writeFile(keyFile, `${SEED}\n`, { encoding: 'utf8', mode: 0o600 });

    const result = await agent(['--rotate-key', '--scope-id', '123456789012', '--key-file', keyFile], {
      CLOUDMAP_AGENT_KEY: undefined,
    });
    expect(result.exitCode).toBe(0);

    const [rotation] = ingest.on('rotate-key');
    expect(rotation).toBeDefined();
    const headers = headersFromWire((name) => rotation?.headers[name.toLowerCase()]);
    expect(headers.publicKey).toBe(PUBLIC_KEY);
    expect(headers.publicKeyNew).toBeDefined();
    expect(headers.agent).toBe(await fingerprint(headers.publicKey));

    const signatures = {
      signature: rotation?.headers['x-cloudmap-signature'] ?? '',
      signatureNew: rotation?.headers['x-cloudmap-signature-new'] ?? '',
    };
    const input = { sourceId: SOURCE_ID, headers, bodyBytes: new Uint8Array(rotation?.body ?? Buffer.alloc(0)) };
    expect(await verifyRotation(input, signatures, headers.publicKey)).toBe(true);
    expect(await verifyRotation(input, { ...signatures, signatureNew: signatures.signature }, headers.publicKey)).toBe(false);

    const stored = (await readFile(keyFile, 'utf8')).trim();
    expect(stored).not.toBe(SEED);
    expect(`${result.stdout}${result.stderr}`).not.toContain(stored);
  });

  it('refuses to rotate when there is nowhere to keep the new key, and sends nothing', async () => {
    ingest = await startFakeIngest(ok);
    const result = await agent(['--rotate-key', '--scope-id', '123456789012']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--key-file|keygen --rotate/);
    expect(ingest.on('rotate-key')).toHaveLength(0);
  });

  it('tells the operator to install the provider package rather than crashing', async () => {
    ingest = await startFakeIngest(ok);
    const result = await runCli(['agent', '--source', 'aws', '--once', '--url', ingest.url], {
      env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('npm i @mihari/cloudmap-aws');
    expect(result.stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|at Object\./);
  });

});

/**
 * The same command in this process, so the decisions are visible and the
 * exit-code mapping is not read out of a child's status word.
 */
describe('cloudmap agent, in process', () => {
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

  const withEnv = async <T>(env: Record<string, string | undefined>, body: () => Promise<T>): Promise<T> => {
    const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
    Object.assign(process.env, env);
    try {
      return await body();
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };

  it('pushes one snapshot and returns the partial-coverage code', async () => {
    ingest = await startFakeIngest(ok);
    const io = capture();
    const code = await withEnv({ CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED }, () =>
      run(['agent', '--source', 'file', '--file', snapshot, '--url', ingest?.url ?? '', '--once'], io.io),
    );

    expect(code).toBe(EXIT_PARTIAL);
    expect(ingest.on('snapshots')).toHaveLength(1);
    expect(io.text()).not.toContain(SEED);
    expect(io.text()).not.toContain(TOKEN);
  });

  it('returns the auth code when the token is refused, and says nothing about the key', async () => {
    ingest = await startFakeIngest(() => ({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'bad token' } } }));
    const io = capture();
    const code = await withEnv({ CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED }, () =>
      run(['agent', '--source', 'file', '--file', snapshot, '--url', ingest?.url ?? '', '--once'], io.io),
    );
    expect(code).toBe(4);
    expect(io.text()).not.toContain(TOKEN);
  });

  it('re-scrubs what the file source read, so a foreign collector cannot push a secret', async () => {
    // --source file is the default and the documented escape hatch for a
    // bring-your-own collector: its output is validated but not otherwise
    // trusted, exactly as `push` treats a file anyone may have written.
    const clean = JSON.parse(await readFile(snapshot, 'utf8')) as { resources: Array<{ raw: Record<string, unknown> }> };
    const [first] = clean.resources;
    if (first === undefined) throw new Error('the fixture has no resource to plant a secret in');
    await writeFile(
      snapshot,
      JSON.stringify({ ...clean, resources: [{ ...first, raw: { ...first.raw, password: PLANTED_SECRET } }, ...clean.resources.slice(1)] }),
      'utf8',
    );

    ingest = await startFakeIngest(ok);
    const result = await agent(['--once']);

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const bodies = ingest.on('snapshots').map((request) => gunzipSync(request.body).toString('utf8'));
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) expect(body).not.toContain(PLANTED_SECRET);
    expect(result.stderr).toMatch(/scrub: \d+ field\(s\) redacted/);
  });

  it('carries what the self-check saw into the coverage it pushes, not only onto stderr', async () => {
    // 05-TECH-DOC §12: a warn-class grant is reported, never fatal — and it has
    // to reach the map, where the partial-coverage banner and Sources/Show read it.
    const providerModule = join(temp.path, 'fake-aws.mjs');
    await writeFile(
      providerModule,
      `import { readFileSync } from 'node:fs';
export const createAwsApi = () => ({});
export const scanAws = async () => JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8'));
export const simulatePrincipalPolicy = async () => ({
  EvaluationResults: [{ EvalActionName: 'kms:Decrypt', EvalDecision: 'allowed', EvalResourceName: '*' }],
});
`,
      'utf8',
    );

    ingest = await startFakeIngest(ok);
    const result = await runCli(
      ['agent', '--source', 'aws', '--provider-module', providerModule, '--url', ingest.url, '--once'],
      { env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED } },
    );

    expect(result.stderr).toContain('self-check warn: kms:Decrypt');
    const [chunk] = ingest.on('snapshots');
    if (chunk === undefined) throw new Error('nothing was pushed');
    const pushed = JSON.parse(gunzipSync(chunk.body).toString('utf8')) as {
      coverage: ReadonlyArray<{ service: string; status: string; error?: string }>;
    };
    const row = pushed.coverage.find((entry) => entry.service === 'self-check');
    expect(row?.status).toBe('unsupported');
    expect(row?.error).toContain('kms:Decrypt');
  });

  it('refuses to start against AWS when the provider exposes no permission probe', async () => {
    // 05-TECH-DOC §12: the self-check is mandatory for --scope account *and* for
    // a long-running `cloudmap agent` against AWS — a dedicated role is expected
    // there, so "cannot check" is a refusal rather than a printed shrug.
    const providerModule = join(temp.path, 'fake-aws-no-probe.mjs');
    await writeFile(
      providerModule,
      `import { readFileSync } from 'node:fs';
export const createAwsApi = () => ({});
export const scanAws = async () => JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8'));
`,
      'utf8',
    );

    ingest = await startFakeIngest(ok);
    const result = await runCli(
      ['agent', '--source', 'aws', '--provider-module', providerModule, '--url', ingest.url, '--once'],
      { env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED } },
    );

    expect(result.exitCode).toBe(4);
    expect(result.stderr).toContain('add the CloudmapSelfCheck statement');
    expect(ingest.on('snapshots')).toHaveLength(0);
  });

  it('redacts the token even when the endpoint reflects it back in an error body', async () => {
    // A hostile, compromised or MITM'd ingest endpoint can echo the Authorization
    // header it was presented with. The failure is fatal, so it leaves execute()
    // and is printed by the top-level dispatcher: that path must redact too.
    ingest = await startFakeIngest((request) => ({
      status: 401,
      body: { error: { code: 'UNAUTHORIZED', message: `token rejected: ${request.headers.authorization ?? ''}` } },
    }));
    const result = await agent(['--once']);

    expect(result.exitCode).toBe(4);
    const everything = `${result.stdout}${result.stderr}`;
    expect(everything).not.toContain(TOKEN);
    expect(everything).toContain('[redacted]');
  });

  it('rejects a --max-cycles that is not a positive integer', async () => {
    const io = capture();
    const code = await withEnv({ CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED }, () =>
      run(['agent', '--source', 'file', '--file', snapshot, '--url', 'http://127.0.0.1:1/x', '--max-cycles', 'soon'], io.io),
    );
    expect(code).toBe(1);
    expect(io.text()).toMatch(/--max-cycles/);
  });

  it('names an unknown --source instead of guessing one', async () => {
    const io = capture();
    const code = await withEnv({ CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED }, () =>
      run(['agent', '--source', 'gcp', '--url', 'http://127.0.0.1:1/x'], io.io),
    );
    expect(code).not.toBe(0);
    expect(io.text()).toMatch(/gcp/);
  });
});
