// SPDX-License-Identifier: MIT

/**
 * In-process runs of the dispatcher. The spawn tests next to each command prove
 * the real binary behaves; these prove the same code paths with the exit-code
 * mapping visible, and without a child process in the way.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { policies } from '@mihari/cloudmap/policy';
import { EXPORT_FORMATS } from '@mihari/cloudmap/render';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PROVIDER_NAMES } from './agent/providers.js';
import { IMPORT_TARGETS } from './commands/import.js';
import { run } from './index.js';
import type { CliIo } from './io.js';
import { fixture, golden, tempDir } from './testing.js';
import { EXIT_AUTH, EXIT_ERROR, EXIT_OK, EXIT_VALIDATION } from './usage.js';

const SNAPSHOT = fixture('snapshots/aws-small.json');

interface Capture {
  readonly io: CliIo;
  out: () => string;
  err: () => string;
}

const capture = (): Capture => {
  let out = '';
  let err = '';
  return {
    io: {
      write: (text: string) => {
        out += text;
      },
      writeErr: (text: string) => {
        err += text;
      },
    },
    out: () => out,
    err: () => err,
  };
};

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

describe('run()', () => {
  it('prints usage and exits 0 with no arguments', async () => {
    const c = capture();
    expect(await run([], c.io)).toBe(EXIT_OK);
    expect(c.out()).toContain('Commands:');
    expect(c.err()).toBe('');
  });

  it('names in its help every import source, export format and provider', async () => {
    const c = capture();
    await run([], c.io);
    const helpOf = (command: string): string => c.out().split('\n').find((text) => text.startsWith(`  ${command} `)) ?? '';
    for (const target of IMPORT_TARGETS) expect(helpOf('import')).toContain(target);
    for (const format of EXPORT_FORMATS) expect(helpOf('render')).toContain(format);
    for (const provider of PROVIDER_NAMES) expect(helpOf('discover')).toContain(provider);
  });

  it('exits 1 on an unknown command without loading anything', async () => {
    const c = capture();
    expect(await run(['discover'], c.io)).toBe(EXIT_ERROR);
    expect(c.err()).toContain('discover');
  });

  it('prints the AWS policy on stdout and its caveats on stderr', async () => {
    const c = capture();
    expect(await run(['policy', 'aws'], c.io)).toBe(EXIT_OK);
    expect(c.out()).toBe(policies.aws.text);
    expect(c.err()).toMatch(/ReadOnlyAccess/);
  });

  it('validates a snapshot and rejects a broken one with exit 3', async () => {
    const ok = capture();
    expect(await run(['validate', SNAPSHOT], ok.io)).toBe(EXIT_OK);

    const broken = join(temp.path, 'broken.json');
    await writeFile(broken, '{"schema":"cloudmap.snapshot/v1"}', 'utf8');
    const bad = capture();
    expect(await run(['validate', broken], bad.io)).toBe(EXIT_VALIDATION);
    expect(bad.err()).toMatch(/violation/);
  });

  it('renders the diff golden', async () => {
    const changed = join(temp.path, 'changed.json');
    const base = JSON.parse(await readFile(SNAPSHOT, 'utf8')) as {
      resources: { name: string }[];
      relationships: unknown[];
    };
    await writeFile(
      changed,
      JSON.stringify({
        ...base,
        id: 'f'.repeat(64),
        resources: base.resources.slice(0, -1).map((r, i) => (i === 0 ? { ...r, name: `${r.name}-renamed` } : r)),
        relationships: base.relationships.slice(0, -1),
      }),
      'utf8',
    );

    const c = capture();
    expect(await run(['diff', SNAPSHOT, changed], c.io)).toBe(EXIT_OK);
    expect(c.out()).toBe(await readFile(golden('diff-aws-small.md'), 'utf8'));
  });

  it('imports a tfstate and writes a snapshot that validates', async () => {
    const out = join(temp.path, 'graph.json');
    const imported = capture();
    expect(await run(['import', 'tf', '--state', fixture('tfstate/aws-estate.tfstate.json'), '-o', out], imported.io)).toBe(
      EXIT_OK,
    );
    const validated = capture();
    expect(await run(['validate', out], validated.io)).toBe(EXIT_OK);
  });

  it('writes drawio to stdout', async () => {
    const c = capture();
    expect(await run(['render', SNAPSHOT, '--format', 'drawio'], c.io)).toBe(EXIT_OK);
    expect(c.out()).toMatch(/<mxfile/);
  });

  it('prints a key pair whose fingerprint is on stdout', async () => {
    const c = capture();
    expect(await run(['keygen', '--ci'], c.io)).toBe(EXIT_OK);
    expect(c.out()).toMatch(/^Fingerprint: [A-Z2-7]{4}(-[A-Z2-7]{4}){7}$/m);
    expect(c.out()).toMatch(/^CLOUDMAP_AGENT_KEY=/m);
  });

  it('doctor exits 0 and reports the optional packages', async () => {
    const c = capture();
    expect(await run(['doctor'], c.io)).toBe(EXIT_OK);
    expect(c.out()).toMatch(/optional packages/);
  });

  it('push exits 4 with no credential and never reaches the network', async () => {
    const previous = { token: process.env.CLOUDMAP_TOKEN, key: process.env.CLOUDMAP_AGENT_KEY };
    delete process.env.CLOUDMAP_TOKEN;
    delete process.env.CLOUDMAP_AGENT_KEY;
    try {
      const c = capture();
      expect(await run(['push', SNAPSHOT, '--url', 'http://127.0.0.1:9/v1/ingest/cloudmap'], c.io)).toBe(EXIT_AUTH);
      expect(c.err()).toMatch(/CLOUDMAP_TOKEN/);
    } finally {
      if (previous.token !== undefined) process.env.CLOUDMAP_TOKEN = previous.token;
      if (previous.key !== undefined) process.env.CLOUDMAP_AGENT_KEY = previous.key;
    }
  });

  it('pushes a snapshot end to end: config, hello, one chunk', async () => {
    const config = {
      fullIntervalMin: 60,
      deltaIntervalSec: 30,
      excludedKinds: [],
      maxResources: 5000,
      scopeStatus: 'active',
    };
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push((request.url ?? '/').split('?')[0] ?? '');
      request.resume();
      request.on('end', () => {
        response.writeHead(request.method === 'GET' ? 200 : 202, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ sourceId: 'src-1', accepted: true, lastSeq: 1, config }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const previous = { token: process.env.CLOUDMAP_TOKEN, key: process.env.CLOUDMAP_AGENT_KEY };
    process.env.CLOUDMAP_TOKEN = 'mih_ingest_in_process';
    process.env.CLOUDMAP_AGENT_KEY = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
    try {
      const c = capture();
      const code = await run(['push', SNAPSHOT, '--url', `http://127.0.0.1:${String(port)}/v1/ingest/cloudmap`], c.io);
      expect(code).toBe(EXIT_OK);
      expect(seen).toEqual([
        '/v1/ingest/cloudmap/config',
        '/v1/ingest/cloudmap/hello',
        '/v1/ingest/cloudmap/snapshots',
      ]);
      expect(c.out()).toMatch(/accepted seq 1/);
    } finally {
      process.env.CLOUDMAP_TOKEN = previous.token ?? '';
      process.env.CLOUDMAP_AGENT_KEY = previous.key ?? '';
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('push refuses a secret on the command line before doing anything', async () => {
    const c = capture();
    expect(await run(['push', SNAPSHOT, '--url', 'http://127.0.0.1:9', '--token', 'secret-value'], c.io)).toBe(EXIT_ERROR);
    expect(`${c.out()}${c.err()}`).not.toContain('secret-value');
  });
});
