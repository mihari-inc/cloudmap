// SPDX-License-Identifier: MIT

/**
 * The agent in a pod that is told which Secret keeps its key: the command, the
 * real store and the real calls, with only the API server replaced — a
 * transport that keeps one Secret the way the API server does (versioned,
 * patched only at the version asked for, a dry run that changes nothing).
 *
 * What is under test is the command's side of the bargain: the key is created
 * in the Secret and not in the key file it is also given, and a rotation is
 * only sent when the Secret can take the new key.
 */
import { copyFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { run } from '../index.js';
import type { CliIo } from '../io.js';
import { resolveSigningKey } from '../push/credentials.js';
import { fixture, startFakeIngest, tempDir } from '../testing.js';
import type { FakeIngest, IngestResponder } from '../testing.js';

const cluster = vi.hoisted(() => {
  const state = {
    data: {} as Record<string, string>,
    version: 1,
    writes: 0,
    dryRuns: 0,
    /** What a dry run answers instead of 200. */
    dryRunStatus: undefined as number | undefined,
    /** What a real write answers instead of landing. */
    writeStatus: undefined as number | undefined,
  };
  const secret = (): string => JSON.stringify({ kind: 'Secret', metadata: { resourceVersion: String(state.version) }, data: state.data });
  const deps = {
    env: { CLOUDMAP_KEY_SECRET: 'agent-key', POD_NAMESPACE: 'test', KUBERNETES_SERVICE_HOST: '10.96.0.1', KUBERNETES_SERVICE_PORT: '443' },
    readFile: async (path: string): Promise<string> => (path.endsWith('/token') ? 'pod-token' : 'CA PEM'),
    pause: async (): Promise<void> => undefined,
    request: async (request: { readonly method: string; readonly url: string; readonly body?: string }) => {
      if (request.method === 'GET') return { status: 200, body: secret() };
      if (request.url.endsWith('?dryRun=All')) {
        state.dryRuns += 1;
        return state.dryRunStatus === undefined ? { status: 200, body: secret() } : { status: state.dryRunStatus, body: 'refused' };
      }
      state.writes += 1;
      if (state.writeStatus !== undefined) return { status: state.writeStatus, body: 'failed' };
      const patch = JSON.parse(request.body ?? '{}') as { metadata?: { resourceVersion?: string }; data?: Record<string, string> };
      const asked = patch.metadata?.resourceVersion;
      if (asked !== undefined && asked !== String(state.version)) return { status: 409, body: 'conflict' };
      state.data = { ...state.data, ...(patch.data ?? {}) };
      state.version += 1;
      return { status: 200, body: secret() };
    },
  };
  return { state, deps };
});

vi.mock('../agent/in-cluster-secret-api.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../agent/in-cluster-secret-api.js')>();
  return { ...real, secretStoreFromEnvironment: async () => await real.secretStoreFromEnvironment(cluster.deps) };
});

const TOKEN = 'mih_ingest_test_token';
const EXIT_AUTH = 4;
/** The fixture estate has one `denied` coverage row, so a run that pushed is exit 2. */
const EXIT_PARTIAL = 2;
const ROTATED_SEED = 'tR2bN0mVh7m6mQ0m5i9Vb0aUuFh1B8x0oJ0Jm3n1b2Y=';
const CONFIG = { fullIntervalMin: 60, deltaIntervalSec: 30, excludedKinds: [], maxResources: 5000, scopeStatus: 'active' } as const;

const takesEverything: IngestResponder = (request) =>
  request.route === 'snapshots'
    ? { status: 202, body: { sourceId: 'src-1', accepted: true, lastSeq: 1, config: CONFIG } }
    : { status: 200, body: { sourceId: 'src-1', config: CONFIG } };

/** What the ingest endpoint answers; a test replaces it to refuse a key. */
let answer: IngestResponder = takesEverything;

let ingest: FakeIngest;
let temp: Awaited<ReturnType<typeof tempDir>>;
let snapshot: string;
let keyFile: string;

beforeEach(async () => {
  answer = takesEverything;
  Object.assign(cluster.state, { data: {}, version: 1, writes: 0, dryRuns: 0, dryRunStatus: undefined, writeStatus: undefined });
  temp = await tempDir();
  snapshot = join(temp.path, 'estate.json');
  keyFile = join(temp.path, 'agent.key');
  await copyFile(fixture('snapshots/aws-small.json'), snapshot);
  ingest = await startFakeIngest((request, earlier) => answer(request, earlier));
  process.env['CLOUDMAP_TOKEN'] = TOKEN;
  delete process.env['CLOUDMAP_AGENT_KEY'];
});
afterEach(async () => {
  delete process.env['CLOUDMAP_TOKEN'];
  await ingest.close();
  await temp.cleanup();
});

/** One run of the agent, its exit code and everything it wrote. */
const agent = async (extra: readonly string[]): Promise<{ readonly code: number; readonly text: string }> => {
  let text = '';
  const io: CliIo = {
    write: (chunk) => {
      text += chunk;
    },
    writeErr: (chunk) => {
      text += chunk;
    },
  };
  const code = await run(['agent', '--source', 'file', '--file', snapshot, '--url', ingest.url, '--key-file', keyFile, ...extra], io);
  return { code, text };
};

const fingerprintIn = (text: string): string | undefined => /Fingerprint:\s+(\S+)/.exec(text)?.[1];
const stored = (key: string): string => Buffer.from(cluster.state.data[key] ?? '', 'base64').toString('utf8');
const rotateKey = ['--rotate-key', '--scope-id', '123456789012'] as const;

describe('cloudmap agent, in a pod told which Secret keeps its key', () => {
  it('creates its key in that Secret, reads it back at the next start, and leaves the key file alone', async () => {
    const first = await agent(['--once']);
    const second = await agent(['--once']);

    expect(first.text).toMatch(/generated a new agent key in Secret test\/agent-key/);
    expect(second.text).not.toMatch(/generated a new agent key/);
    expect(fingerprintIn(second.text)).toBe(fingerprintIn(first.text));
    expect(stored('fingerprint')).toBe(fingerprintIn(first.text));
    expect(cluster.state.writes).toBe(1);
    await expect(stat(keyFile)).rejects.toThrow();
    expect(`${first.text}${second.text}`).not.toContain(stored('seed'));
  });

  it('rotates into the Secret, having first asked whether it may write there', async () => {
    const first = await agent(['--once']);
    const before = stored('seed');

    const rotation = await agent(rotateKey);
    const next = await agent(['--once']);

    expect(rotation.code).toBe(0);
    expect(cluster.state.dryRuns).toBe(1);
    expect(ingest.on('rotate-key')).toHaveLength(1);
    expect(stored('seed')).not.toBe(before);
    expect(rotation.text).toMatch(/new key stored in Secret test\/agent-key/);
    expect(fingerprintIn(next.text)).not.toBe(fingerprintIn(first.text));
    expect(fingerprintIn(next.text)).toBe(stored('fingerprint'));
    expect(`${rotation.text}${next.text}`).not.toContain(stored('seed'));
  });

  it('takes the key a rotation put in the Secret while it runs, without a restart', async () => {
    const rotated = await resolveSigningKey({ keyEnv: 'UNUSED', seed: ROTATED_SEED });
    const first = await agent(['--once']);
    const started = fingerprintIn(first.text)?.toLowerCase();
    // The rotation happens beside the running agent: the Secret holds the new
    // key, and the server refuses the one the agent read at its start.
    answer = (request, earlier) => {
      if (request.route !== 'hello' || request.headers['x-cloudmap-agent'] !== started) return takesEverything(request, earlier);
      cluster.state.data = { ...cluster.state.data, seed: Buffer.from(ROTATED_SEED, 'utf8').toString('base64') };
      return { status: 409, body: { error: { code: 'AGENT_KEY_MISMATCH', message: 'pinned to another key' } } };
    };
    const before = ingest.on('snapshots').length;

    const run = await agent(['--once']);

    expect(run.code).toBe(EXIT_PARTIAL);
    const pushed = ingest.on('snapshots').slice(before);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.headers['x-cloudmap-agent']).toBe(rotated.agentId);
    expect(run.text).toContain(`signing with ${rotated.agentId.toUpperCase()}`);
    expect(run.text).not.toContain(ROTATED_SEED);
  });

  it('sends no rotation when the Secret would refuse the new key', async () => {
    await agent(['--once']);
    const before = stored('seed');
    cluster.state.dryRunStatus = 403;

    const rotation = await agent(rotateKey);

    expect(rotation.code).toBe(EXIT_AUTH);
    expect(rotation.text).toMatch(/not allowed to write the Secret test\/agent-key/);
    expect(ingest.on('rotate-key')).toHaveLength(0);
    expect(stored('seed')).toBe(before);
  });

  it('says the agent is locked out when the server took the new key and the Secret did not, and which key to arm', async () => {
    const first = await agent(['--once']);
    const before = stored('seed');
    const writesBefore = cluster.state.writes;
    cluster.state.writeStatus = 503;

    const rotation = await agent(rotateKey);

    expect(rotation.code).not.toBe(0);
    expect(ingest.on('rotate-key')).toHaveLength(1);
    // Tried again before giving up: the new key had no other copy.
    expect(cluster.state.writes).toBe(writesBefore + 3);
    expect(stored('seed')).toBe(before);
    expect(rotation.text).toMatch(/could not be stored in Secret test\/agent-key/);
    // The key to arm is the one the Secret still holds, which the next start presents: the new one is lost.
    expect(rotation.text).toContain(`Arm next key`);
    expect(rotation.text).toMatch(new RegExp(`still holds its previous key ${fingerprintIn(first.text) ?? 'missing'}`));
    expect(fingerprintIn((await agent(['--once'])).text)).toBe(fingerprintIn(first.text));
  });
});
