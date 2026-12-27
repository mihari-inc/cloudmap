// SPDX-License-Identifier: MIT
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, runCli, tempDir } from '../testing.js';

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

describe('cloudmap validate', () => {
  it('accepts a shipped snapshot fixture', async () => {
    const result = await runCli(['validate', fixture('snapshots/aws-small.json')]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/cloudmap\.snapshot\/v1/);
    expect(result.stdout).toMatch(/11 resources/);
  });

  it('exits 3 and names the failing path on a schema violation', async () => {
    const path = join(temp.path, 'broken.json');
    await writeFile(path, JSON.stringify({ schema: 'cloudmap.snapshot/v1', resources: [] }), 'utf8');
    const result = await runCli(['validate', path]);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toMatch(/id|takenAt|kind/);
  });

  it('gives a minimum when the document has more violations than are listed', async () => {
    const path = join(temp.path, 'hostile.json');
    await writeFile(path, JSON.stringify({ schema: 'cloudmap.snapshot/v1', resources: Array(30_000).fill(0) }), 'utf8');
    const result = await runCli(['validate', path]);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toMatch(/^at least 1000 schema violation\(s\) in /);
    expect(result.stderr).toMatch(/\(\+980 or more\)$/m);
  });

  it('exits 3 when the file is not JSON at all', async () => {
    const path = join(temp.path, 'not-json.json');
    await writeFile(path, 'nope', 'utf8');
    const result = await runCli(['validate', path]);
    expect(result.exitCode).toBe(3);
  });
});
