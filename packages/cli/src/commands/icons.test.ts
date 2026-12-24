// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ICON_SET_IDS, vendorIconAttributions } from '../icons/sets.js';
import { ICONS_DIR_ENV, iconsCacheDirectory } from '../icons/store.js';
import { runCli, tempDir } from '../testing.js';
import { EXIT_ERROR, EXIT_OK, EXIT_VALIDATION } from '../usage.js';

/**
 * Stand-in for a vendor archive: bytes this repository owns. No vendor artwork
 * is committed, downloaded or served anywhere in this suite — the command is
 * what is under test, never the artwork.
 */
const STUB_ARCHIVE = Buffer.from('PK cloudmap test bytes, not vendor artwork\n');
const DIGEST = createHash('sha256').update(STUB_ARCHIVE).digest('hex');
const WRONG_DIGEST = 'f'.repeat(64);

/** A loopback server that answers every path with the recorded bytes. */
const startStubVendor = async (
  bytes: Buffer,
): Promise<{ readonly url: string; readonly hits: readonly string[]; readonly close: () => Promise<void> }> => {
  const hits: string[] = [];
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    hits.push(request.url ?? '/');
    response.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(bytes.length) });
    response.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/aws-architecture-icons.zip`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

let temp: Awaited<ReturnType<typeof tempDir>>;
let cache: string;
let source: string;
let stub: Awaited<ReturnType<typeof startStubVendor>> | undefined;

const env = (): Readonly<Record<string, string>> => ({ [ICONS_DIR_ENV]: cache });

beforeEach(async () => {
  temp = await tempDir();
  cache = join(temp.path, 'icons-cache');
  source = join(temp.path, 'stub.zip');
  await writeFile(source, STUB_ARCHIVE);
});

afterEach(async () => {
  await stub?.close();
  stub = undefined;
  await temp.cleanup();
});

describe('cloudmap icons fetch', () => {
  it('refuses without --accept-terms, names the terms and writes nothing', async () => {
    const result = await runCli(['icons', 'fetch', 'aws', '--from', source, '--sha256', DIGEST], { env: env() });
    expect(result.exitCode).toBe(EXIT_ERROR);
    expect(result.stderr).toContain('--accept-terms');
    expect(result.stderr).toContain('AWS Architecture Icons');
    expect(result.stderr).toContain('https://aws.amazon.com/architecture/icons');
    expect(existsSync(cache)).toBe(false);
  });

  it('refuses for every set, each naming its own terms and where to read them', async () => {
    for (const id of ICON_SET_IDS) {
      const result = await runCli(['icons', 'fetch', id], { env: env() });
      const attribution = vendorIconAttributions().find((entry) => entry.id === id);
      expect(result.exitCode).toBe(EXIT_ERROR);
      expect(result.stderr).toContain(attribution?.name ?? '<none>');
      expect(result.stderr).toContain(attribution?.termsUrl ?? '<none>');
    }
    expect(existsSync(cache)).toBe(false);
  });

  it('aborts on a checksum mismatch, naming the file and both digests', async () => {
    const result = await runCli(['icons', 'fetch', 'aws', '--accept-terms', '--from', source, '--sha256', WRONG_DIGEST], {
      env: env(),
    });
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toContain(source);
    expect(result.stderr).toContain(WRONG_DIGEST);
    expect(result.stderr).toContain(DIGEST);
    expect(existsSync(join(cache, 'aws'))).toBe(false);
  });

  it('aborts on a mismatch against a pin the manifest carries, naming the manifest', async () => {
    const manifest = join(temp.path, 'icons.manifest.json');
    await writeFile(
      manifest,
      JSON.stringify({
        schema: 'cloudmap.icons/v1',
        sets: [{ id: 'aws', archive: 'aws-architecture-icons.zip', url: '', sha256: WRONG_DIGEST }],
      }),
      'utf8',
    );
    const result = await runCli(['icons', 'fetch', 'aws', '--accept-terms', '--from', source, '--manifest', manifest], {
      env: env(),
    });
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toContain(manifest);
    expect(result.stderr).toContain(source);
    expect(existsSync(join(cache, 'aws'))).toBe(false);
  });

  it('verifies downloaded bytes too, and keeps nothing when they do not match', async () => {
    stub = await startStubVendor(STUB_ARCHIVE);
    const result = await runCli(['icons', 'fetch', 'aws', '--accept-terms', '--url', stub.url, '--sha256', WRONG_DIGEST], {
      env: env(),
    });
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(stub.hits).toHaveLength(1);
    expect(existsSync(join(cache, 'aws'))).toBe(false);
  });

  it('caches the archive and records its digest when the bytes match', async () => {
    stub = await startStubVendor(STUB_ARCHIVE);
    const result = await runCli(['icons', 'fetch', 'aws', '--accept-terms', '--url', stub.url, '--sha256', DIGEST], {
      env: env(),
    });
    expect(result.exitCode).toBe(EXIT_OK);

    const archive = join(cache, 'aws', 'aws-architecture-icons.zip');
    expect(await readFile(archive)).toEqual(STUB_ARCHIVE);
    expect(result.stdout).toContain(archive);

    const recorded = JSON.parse(await readFile(join(cache, 'aws', 'icons.manifest.json'), 'utf8')) as {
      readonly set: string;
      readonly sha256: string;
      readonly bytes: number;
      readonly source: string;
    };
    expect(recorded.set).toBe('aws');
    expect(recorded.sha256).toBe(DIGEST);
    expect(recorded.bytes).toBe(STUB_ARCHIVE.byteLength);
    expect(recorded.source).toBe(stub.url);
  });

  it('prints the attribution and says the artwork is not part of the distribution', async () => {
    const result = await runCli(['icons', 'fetch', 'gcp', '--accept-terms', '--from', source, '--sha256', DIGEST], {
      env: env(),
    });
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stderr).toContain('Google Cloud');
    expect(result.stderr).toMatch(/not (part of|redistributed)/i);
    expect(existsSync(join(cache, 'gcp', 'icons.manifest.json'))).toBe(true);
  });

  it('refuses to guess when neither the manifest nor the flags pin a digest', async () => {
    const result = await runCli(['icons', 'fetch', 'azure', '--accept-terms', '--from', source], { env: env() });
    expect(result.exitCode).toBe(EXIT_ERROR);
    expect(result.stderr).toContain('--sha256');
    expect(existsSync(join(cache, 'azure'))).toBe(false);
  });

  it('names the three sets when asked for one it does not have', async () => {
    const result = await runCli(['icons', 'fetch', 'oracle', '--accept-terms'], { env: env() });
    expect(result.exitCode).toBe(EXIT_ERROR);
    for (const id of ICON_SET_IDS) expect(result.stderr).toContain(id);
  });

  it('names its subcommands when asked for one it does not have', async () => {
    const result = await runCli(['icons', 'download', 'aws'], { env: env() });
    expect(result.exitCode).toBe(EXIT_ERROR);
    expect(result.stderr).toContain('fetch');
    expect(result.stderr).toContain('list');
  });
});

describe('cloudmap icons list', () => {
  it('lists the sets and the cache directory without touching the network', async () => {
    const result = await runCli(['icons', 'list'], { env: env() });
    expect(result.exitCode).toBe(EXIT_OK);
    for (const id of ICON_SET_IDS) expect(result.stdout).toContain(id);
    expect(result.stdout).toContain(cache);
  });
});

describe('cloudmap icons attribution', () => {
  it('prints one machine-readable entry per set for an About panel', async () => {
    const result = await runCli(['icons', 'attribution', '--format', 'json'], { env: env() });
    expect(result.exitCode).toBe(EXIT_OK);
    const entries = JSON.parse(result.stdout) as readonly {
      id: string;
      name: string;
      spdx: string;
      source: string;
      termsUrl: string;
    }[];
    expect(entries.map((entry) => entry.id)).toEqual([...ICON_SET_IDS]);
    for (const entry of entries) {
      expect(entry.spdx).toBe('NOASSERTION');
      expect(entry.source).toMatch(/^https:\/\//);
      expect(entry.termsUrl).toMatch(/^https:\/\//);
      expect(entry.name.length).toBeGreaterThan(0);
    }
  });
});

describe('the icon cache', () => {
  it(`is under the config directory unless ${ICONS_DIR_ENV} says otherwise`, () => {
    const previous = process.env[ICONS_DIR_ENV];
    try {
      delete process.env[ICONS_DIR_ENV];
      expect(iconsCacheDirectory().endsWith(join('cloudmap', 'icons'))).toBe(true);
      process.env[ICONS_DIR_ENV] = cache;
      expect(iconsCacheDirectory()).toBe(cache);
    } finally {
      if (previous === undefined) delete process.env[ICONS_DIR_ENV];
      else process.env[ICONS_DIR_ENV] = previous;
    }
  });

  it('exports frozen attribution lines the app can display verbatim', () => {
    const attributions = vendorIconAttributions();
    expect(attributions.map((entry) => entry.id)).toEqual([...ICON_SET_IDS]);
    expect(Object.isFrozen(attributions)).toBe(true);
    for (const entry of attributions) expect(Object.isFrozen(entry)).toBe(true);
  });
});
