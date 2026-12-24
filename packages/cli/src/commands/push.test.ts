// SPDX-License-Identifier: MIT
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { fingerprint, headersFromWire, isGzip, verify } from '@mihari/cloudmap/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { fixture, runCli } from '../testing.js';

import { gunzipSync } from 'node:zlib';

const SNAPSHOT = fixture('snapshots/aws-small.json');
const DECLARED = fixture('snapshots/mixed-declared.json');
const TOKEN = 'mih_ingest_test_token';
const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
/** Value planted in a hand-edited snapshot; it must never reach the wire. */
const PLANTED_SECRET = 'hunter2-hunter2-hunter2-hunter2';

const CONFIG = {
  fullIntervalMin: 60,
  deltaIntervalSec: 30,
  excludedKinds: [],
  maxResources: 5000,
  scopeStatus: 'active',
} as const;

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

type Responder = (request: Recorded, earlier: readonly Recorded[]) => { readonly status: number; readonly body: unknown };

interface FakeIngest {
  readonly url: string;
  readonly requests: readonly Recorded[];
  close: () => Promise<void>;
}

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

const headerRecord = (request: IncomingMessage): Record<string, string> =>
  Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : (value ?? '')]),
  );

const startIngest = async (respond: Responder): Promise<FakeIngest> => {
  const requests: Recorded[] = [];
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const recorded: Recorded = {
        method: request.method ?? 'GET',
        path: request.url ?? '/',
        headers: headerRecord(request),
        body: await readBody(request),
      };
      const earlier = [...requests];
      requests.push(recorded);
      const { status, body } = respond(recorded, earlier);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1/ingest/cloudmap`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const helloRequired = { error: { code: 'HELLO_REQUIRED', message: 'unknown (source, agent) pair' } };

const defaultResponder: Responder = (request, earlier) => {
  if (request.path.startsWith('/v1/ingest/cloudmap/config')) return { status: 200, body: { sourceId: 'src-1', config: CONFIG } };
  if (request.path.endsWith('/hello')) return { status: 200, body: { sourceId: 'src-1', config: CONFIG } };
  const firstPush = !earlier.some((r) => r.path.endsWith('/snapshots') || r.path.endsWith('/imports'));
  return firstPush
    ? { status: 403, body: helloRequired }
    : { status: 202, body: { sourceId: 'src-1', accepted: true, lastSeq: 1, config: CONFIG } };
};

let ingest: FakeIngest | undefined;

afterEach(async () => {
  await ingest?.close();
  ingest = undefined;
});

const push = async (args: readonly string[], env: Record<string, string | undefined> = {}) =>
  runCli(args, { env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED, ...env } });

describe('cloudmap push', () => {
  it('sends hello before the first chunk, re-sends it on 403 HELLO_REQUIRED, and signs every request', async () => {
    ingest = await startIngest(defaultResponder);
    const result = await push(['push', SNAPSHOT, '--url', ingest.url]);

    expect(result.stderr).not.toContain(SEED);
    expect(result.exitCode).toBe(0);

    const paths = ingest.requests.map((r) => r.path.split('?')[0] ?? '');
    expect(paths).toEqual([
      '/v1/ingest/cloudmap/config',
      '/v1/ingest/cloudmap/hello',
      '/v1/ingest/cloudmap/snapshots',
      '/v1/ingest/cloudmap/hello',
      '/v1/ingest/cloudmap/snapshots',
    ]);

    for (const request of ingest.requests) {
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(JSON.stringify(request.headers)).not.toContain(SEED);
    }

    const signed = ingest.requests.filter((r) => r.method === 'POST');
    expect(signed).toHaveLength(4);
    for (const request of signed) {
      const headers = headersFromWire((name) => request.headers[name.toLowerCase()]);
      expect(headers.agent).toBe(await fingerprint(headers.publicKey));
      expect(headers.seq).toBeGreaterThan(0);
      expect(headers.chunk).toEqual({ index: 0, total: 1 });
      const signature = request.headers['x-cloudmap-signature'] ?? '';
      const ok = await verify(
        { sourceId: 'src-1', headers, bodyBytes: new Uint8Array(request.body) },
        signature,
        headers.publicKey,
      );
      expect(ok).toBe(true);
    }

    const hello = signed.filter((r) => r.path.endsWith('/hello'));
    for (const request of hello) {
      expect(request.headers['x-cloudmap-kind']).toBe('hello');
      expect(request.headers['content-type']).toMatch(/application\/json/);
      expect(request.headers['content-encoding']).toBeUndefined();
      expect(request.body.byteLength).toBeLessThanOrEqual(4096);
      const body = JSON.parse(request.body.toString('utf8')) as { scope: { externalId: string }; statsByKind: Record<string, number> };
      expect(body.scope.externalId).toBe('123456789012');
      expect(body.statsByKind.instance).toBe(2);
    }

    const chunks = signed.filter((r) => r.path.endsWith('/snapshots'));
    for (const request of chunks) {
      expect(request.headers['x-cloudmap-kind']).toBe('snapshot');
      expect(request.headers['content-encoding']).toBe('gzip');
      expect(request.headers['content-type']).toBe('application/octet-stream');
      expect(isGzip(new Uint8Array(request.body))).toBe(true);
    }
  });

  it('sends a declared snapshot to /imports with its ref', async () => {
    ingest = await startIngest((request, earlier) =>
      request.path.endsWith('/imports') && earlier.length > 0
        ? { status: 202, body: { sourceId: 'src-1', accepted: true, lastSeq: 7, config: CONFIG } }
        : defaultResponder(request, earlier),
    );
    const result = await push(['push', DECLARED, '--url', ingest.url, '--kind', 'declared', '--ref', 'deadbeef', '--seq', '7']);
    expect(result.exitCode).toBe(0);

    const imports = ingest.requests.filter((r) => r.path.endsWith('/imports'));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports[0]?.headers['x-cloudmap-kind']).toBe('declared');
    expect(imports[0]?.headers['x-cloudmap-seq']).toBe('7');
  });

  it('prints the fingerprint an administrator must confirm and exits 5 on a pending scope', async () => {
    ingest = await startIngest((request, earlier) =>
      request.path.endsWith('/hello')
        ? { status: 202, body: { sourceId: 'src-1', accepted: false, config: { ...CONFIG, scopeStatus: 'pending' } } }
        : defaultResponder(request, earlier),
    );
    const result = await push(['push', SNAPSHOT, '--url', ingest.url]);

    expect(result.exitCode).toBe(5);
    expect(`${result.stdout}${result.stderr}`).toMatch(/[A-Z2-7]{4}(-[A-Z2-7]{4}){7}/);
    expect(ingest.requests.some((r) => r.path.endsWith('/snapshots'))).toBe(false);
  });

  it('exits 5 when the server refuses the push', async () => {
    ingest = await startIngest((request, earlier) =>
      request.path.endsWith('/snapshots')
        ? { status: 429, body: { error: { code: 'BYTE_BUDGET', message: 'daily budget exhausted' } } }
        : defaultResponder(request, earlier),
    );
    const result = await push(['push', SNAPSHOT, '--url', ingest.url]);
    expect(result.exitCode).toBe(5);
    expect(result.stderr).toMatch(/BYTE_BUDGET/);
  });

  it('exits 4 when the token is rejected', async () => {
    ingest = await startIngest(() => ({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'bad token' } } }));
    const result = await push(['push', SNAPSHOT, '--url', ingest.url]);
    expect(result.exitCode).toBe(4);
  });

  it('exits 4 when the signing key environment variable is empty', async () => {
    ingest = await startIngest(defaultResponder);
    const result = await push(['push', SNAPSHOT, '--url', ingest.url], { CLOUDMAP_AGENT_KEY: '' });
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toMatch(/CLOUDMAP_AGENT_KEY/);
    expect(ingest.requests).toHaveLength(0);
  });

  it('takes the URL and the token file from a named context in the configuration', async () => {
    ingest = await startIngest(defaultResponder);
    const directory = await mkdtemp(join(tmpdir(), 'cloudmap-config-'));
    try {
      const tokenFile = join(directory, 'token');
      await writeFile(tokenFile, `${TOKEN}\n`, 'utf8');
      await writeFile(
        join(directory, 'config.json'),
        JSON.stringify({ contexts: [{ name: 'prod', url: ingest.url, tokenFile }] }),
        'utf8',
      );

      const result = await push(['push', SNAPSHOT, '--context', 'prod'], {
        CLOUDMAP_CONFIG_DIR: directory,
        CLOUDMAP_TOKEN: undefined,
        CLOUDMAP_INGEST_URL: undefined,
      });
      expect(result.exitCode).toBe(0);
      expect(ingest.requests.length).toBeGreaterThan(0);
      expect(ingest.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fails when --context names nothing configured', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cloudmap-config-'));
    try {
      const result = await push(['push', SNAPSHOT, '--context', 'staging'], { CLOUDMAP_CONFIG_DIR: directory });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/staging/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses a token passed as a command-line value and never echoes it', async () => {
    ingest = await startIngest(defaultResponder);
    const result = await push(['push', SNAPSHOT, '--url', ingest.url, '--token', 'super-secret'], {
      CLOUDMAP_TOKEN: undefined,
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/CLOUDMAP_TOKEN|--token-file|--token-stdin/);
    expect(`${result.stdout}${result.stderr}`).not.toContain('super-secret');
  });

  it('refuses a signing key passed as a command-line value', async () => {
    ingest = await startIngest(defaultResponder);
    const result = await push(['push', SNAPSHOT, '--url', ingest.url, '--key', SEED]);
    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toContain(SEED);
  });

  it('reads the signing seed from --key-file when no key variable is set', async () => {
    ingest = await startIngest(defaultResponder);
    const directory = await mkdtemp(join(tmpdir(), 'cloudmap-key-'));
    try {
      const keyFile = join(directory, 'agent.seed');
      await writeFile(keyFile, `${SEED}\n`, { encoding: 'utf8', mode: 0o600 });

      const result = await push(['push', SNAPSHOT, '--url', ingest.url, '--key-file', keyFile], {
        CLOUDMAP_AGENT_KEY: undefined,
      });
      expect(result.exitCode).toBe(0);
      expect(`${result.stdout}${result.stderr}`).not.toContain(SEED);
      expect(ingest.requests.length).toBeGreaterThan(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('redacts the token even when the endpoint reflects it back in an error body', async () => {
    ingest = await startIngest((request) => ({
      status: 409,
      body: { error: { code: 'AGENT_KEY_MISMATCH', message: `presented ${request.headers.authorization ?? ''}` } },
    }));
    const result = await push(['push', SNAPSHOT, '--url', ingest.url]);

    expect(result.exitCode).not.toBe(0);
    const everything = `${result.stdout}${result.stderr}`;
    expect(everything).not.toContain(TOKEN);
    expect(everything).toContain('[redacted]');
  });

  it('scrubs the snapshot again before signing, so a hand-edited file never leaves the machine', async () => {
    ingest = await startIngest(defaultResponder);
    const directory = await mkdtemp(join(tmpdir(), 'cloudmap-scrub-'));
    try {
      const clean = JSON.parse(await readFile(SNAPSHOT, 'utf8')) as {
        resources: Array<{ raw: Record<string, unknown> }>;
      };
      const [first] = clean.resources;
      if (first === undefined) throw new Error('the fixture has no resource to plant a secret in');
      const planted = {
        ...clean,
        resources: [{ ...first, raw: { ...first.raw, password: PLANTED_SECRET } }, ...clean.resources.slice(1)],
      };
      const file = join(directory, 'hand-edited.json');
      await writeFile(file, JSON.stringify(planted), 'utf8');

      const result = await push(['push', file, '--url', ingest.url]);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toMatch(/scrub: \d+ field\(s\) redacted/);

      const bodies = ingest.requests
        .filter((request) => request.headers['content-encoding'] === 'gzip')
        .map((request) => gunzipSync(request.body).toString('utf8'));
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) expect(body).not.toContain(PLANTED_SECRET);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
