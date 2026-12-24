// SPDX-License-Identifier: MIT
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { tempDir } from '../testing.js';
import { KEY_FILE_MODE, fileKeypairStore, isPrivateMode, resolveAgentKey } from './keypair-store.js';

const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

describe('resolveAgentKey', () => {
  it('takes the seed from the environment and writes nothing', async () => {
    const path = join(temp.path, 'unused.key');
    const resolved = await resolveAgentKey({ keyEnv: 'TEST_KEY', keyFile: path, environment: { TEST_KEY: SEED } });
    expect(resolved.created).toBe(false);
    expect(resolved.origin).toBe('TEST_KEY');
    await expect(stat(path)).rejects.toThrow();
  });

  it('generates a key pair once and reuses it across restarts', async () => {
    const path = join(temp.path, 'agent.key');
    const first = await resolveAgentKey({ keyEnv: 'TEST_KEY', keyFile: path, environment: {} });
    expect(first.created).toBe(true);

    const again = await resolveAgentKey({ keyEnv: 'TEST_KEY', keyFile: path, environment: {} });
    expect(again.created).toBe(false);
    expect(again.identity.agentId).toBe(first.identity.agentId);
  });

  it('writes the key file readable by its owner only', async () => {
    const path = join(temp.path, 'agent.key');
    await resolveAgentKey({ keyEnv: 'TEST_KEY', keyFile: path, environment: {} });
    const mode = (await stat(path)).mode & 0o777;
    expect(mode).toBe(KEY_FILE_MODE);
    expect(isPrivateMode(mode)).toBe(true);
    expect(isPrivateMode(0o644)).toBe(false);
  });

  it('refuses to run with no key and nowhere to keep one', async () => {
    await expect(resolveAgentKey({ keyEnv: 'TEST_KEY', environment: {} })).rejects.toThrow(/TEST_KEY/);
  });

  it('warns about a key file the whole machine can read', async () => {
    const path = join(temp.path, 'loose.key');
    await writeFile(path, `${SEED}\n`, 'utf8');
    await chmod(path, 0o644);
    const resolved = await resolveAgentKey({ keyEnv: 'TEST_KEY', keyFile: path, environment: {} });
    expect(resolved.warnings.join(' ')).toMatch(/0600/);
    expect(resolved.warnings.join(' ')).not.toContain(SEED);
  });
});

describe('fileKeypairStore', () => {
  it('keeps a first key, and afterwards the one that is already there', async () => {
    const path = join(temp.path, 'first.key');
    const store = fileKeypairStore(path);

    expect(await store.storeIfEmpty(SEED)).toBe(SEED);
    expect(await store.storeIfEmpty('another-seed')).toBe(SEED);
    expect((await readFile(path, 'utf8')).trim()).toBe(SEED);
    expect((await stat(path)).mode & 0o777).toBe(KEY_FILE_MODE);
  });


  it('waits for the content of a key file another agent is still writing', async () => {
    const path = join(temp.path, 'racing.key');
    await writeFile(path, '', { mode: KEY_FILE_MODE });
    setTimeout(() => void writeFile(path, `${SEED}\n`), 30);

    expect(await fileKeypairStore(path).storeIfEmpty('another-seed')).toBe(SEED);
  });

  it('takes over a key file left empty: an empty file is not a key', async () => {
    const path = join(temp.path, 'empty.key');
    await writeFile(path, '', { mode: KEY_FILE_MODE });

    expect(await fileKeypairStore(path).storeIfEmpty(SEED)).toBe(SEED);
    expect((await readFile(path, 'utf8')).trim()).toBe(SEED);
  });

  it('proves the key file can be written before a rotation, creating its directory', async () => {
    const path = join(temp.path, 'new', 'agent.key');

    await fileKeypairStore(path).checkWritable();

    expect((await stat(join(temp.path, 'new'))).isDirectory()).toBe(true);
    await expect(stat(path)).rejects.toThrow();
  });

  // Root may write anywhere, so the refusal cannot be shown as root.
  it.skipIf(process.getuid?.() === 0)('says so when the key file could not be written', async () => {
    const locked = join(temp.path, 'locked');
    await mkdir(locked, { mode: 0o500 });

    await expect(fileKeypairStore(join(locked, 'agent.key')).checkWritable()).rejects.toThrow(/locked/);
  });

  it('round-trips a seed without ever putting it in the returned description', async () => {
    const path = join(temp.path, 'store.key');
    const store = fileKeypairStore(path);
    expect(await store.read()).toBeUndefined();
    await store.write(SEED);
    expect(await store.read()).toBe(SEED);
    expect(store.describe).not.toContain(SEED);
    expect((await readFile(path, 'utf8')).trim()).toBe(SEED);
  });
});
