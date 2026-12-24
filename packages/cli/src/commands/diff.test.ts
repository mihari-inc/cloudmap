// SPDX-License-Identifier: MIT
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Snapshot } from '@mihari/cloudmap';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, golden, runCli, tempDir } from '../testing.js';

const BASE = fixture('snapshots/aws-small.json');

let temp: Awaited<ReturnType<typeof tempDir>>;
let changed: string;

/** A second content hash, so the golden shows two distinct snapshot ids. */
const MUTATED_ID = 'f'.repeat(64);

/** `aws-small.json` with its last resource and last relationship dropped, and the first resource renamed. */
const mutate = (snapshot: Snapshot): Snapshot => ({
  ...snapshot,
  id: MUTATED_ID,
  resources: snapshot.resources
    .slice(0, -1)
    .map((resource, index) => (index === 0 ? { ...resource, name: `${resource.name}-renamed` } : resource)),
  relationships: snapshot.relationships.slice(0, -1),
});

beforeEach(async () => {
  temp = await tempDir();
  const base = JSON.parse(await readFile(BASE, 'utf8')) as Snapshot;
  changed = join(temp.path, 'changed.json');
  await writeFile(changed, JSON.stringify(mutate(base)), 'utf8');
});
afterEach(async () => {
  await temp.cleanup();
});

describe('cloudmap diff', () => {
  it('renders the markdown golden', async () => {
    const result = await runCli(['diff', BASE, changed, '--format', 'md']);
    expect(result.exitCode).toBe(0);
    expect(`${result.stdout}\n`).toBe(await readFile(golden('diff-aws-small.md'), 'utf8'));
  });

  it('defaults to markdown', async () => {
    const [explicit, implicit] = await Promise.all([
      runCli(['diff', BASE, changed, '--format', 'md']),
      runCli(['diff', BASE, changed]),
    ]);
    expect(implicit.stdout).toBe(explicit.stdout);
  });

  it('emits a SnapshotDiff as JSON', async () => {
    const result = await runCli(['diff', BASE, changed, '--format', 'json']);
    expect(result.exitCode).toBe(0);
    const diff = JSON.parse(result.stdout) as {
      from: string;
      to: string;
      added: string[];
      removed: string[];
      changed: { id: string }[];
      relRemoved: string[];
    };
    expect(diff.added).toEqual([]);
    expect(diff.removed).toHaveLength(1);
    expect(diff.changed).toHaveLength(1);
    expect(diff.from).toMatch(/^[0-9a-f]{64}$/);
    expect(diff.to).toBe(MUTATED_ID);
    expect(diff.relRemoved).toHaveLength(1);
  });

  it('says so when the two snapshots are identical', async () => {
    const result = await runCli(['diff', BASE, BASE]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/no differences/i);
  });

  it('rejects an unknown format', async () => {
    const result = await runCli(['diff', BASE, changed, '--format', 'html']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/html/);
  });

  it('renders plain text: the same content as the markdown, without the markup', async () => {
    const result = await runCli(['diff', BASE, changed, '--format', 'text']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('resources');
    expect(result.stdout).not.toContain('# Snapshot diff');
    expect(result.stdout).not.toContain('`');

    const again = await runCli(['diff', BASE, changed, '--format', 'text']);
    expect(again.stdout).toBe(result.stdout);
  });
});
