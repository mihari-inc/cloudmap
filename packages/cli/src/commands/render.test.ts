// SPDX-License-Identifier: MIT
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, golden, runCli, tempDir } from '../testing.js';

const GROUP = /<g\s[^>]*class="(cm-container|cm-node)"[^>]*>/g;
const EDGE = /<path\s[^>]*class="cm-edge"[^>]*>/g;
const attribute = (tag: string, name: string): string => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

/**
 * The topology the SVG carries — every container, node and edge with its id and
 * kind, in document order, with no coordinate. Positions move with the layout
 * engine's version; what the golden pins is the graph that was drawn.
 */
const topologyOf = (svg: string): string =>
  [
    ...[...svg.matchAll(GROUP)].map(
      ([tag]) => `${attribute(tag, 'class').replace('cm-', '')} ${attribute(tag, 'data-kind')} ${attribute(tag, 'data-id')}`,
    ),
    ...[...svg.matchAll(EDGE)].map(([tag]) => `edge ${attribute(tag, 'data-kind')} ${attribute(tag, 'data-key')}`),
  ].join('\n');

const SNAPSHOT = fixture('snapshots/aws-small.json');

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

describe('cloudmap layout', () => {
  it('writes a scene graph and reports its stats on stderr', async () => {
    const out = join(temp.path, 'scene.json');
    const result = await runCli(['layout', SNAPSHOT, '-o', out]);
    expect(result.exitCode).toBe(0);

    const document = JSON.parse(await readFile(out, 'utf8')) as {
      schema: string;
      scene: { nodes: unknown[]; edges: unknown[] };
    };
    expect(document.schema).toBe('cloudmap.scene/v1');
    expect(document.scene.nodes.length).toBeGreaterThan(0);
    expect(result.stderr).toMatch(/nodes/);
  });

  it('applies --filter, so a narrower view lays out fewer nodes', async () => {
    const [all, filtered] = await Promise.all([
      runCli(['layout', SNAPSHOT, '-o', join(temp.path, 'all.json')]),
      runCli(['layout', SNAPSHOT, '--filter', 'kind=vpc', '-o', join(temp.path, 'few.json')]),
    ]);
    expect(all.exitCode).toBe(0);
    expect(filtered.exitCode).toBe(0);
    expect(filtered.stderr).toContain('filter kind=vpc');

    const count = async (file: string): Promise<number> =>
      ((JSON.parse(await readFile(join(temp.path, file), 'utf8')) as { scene: { nodes: unknown[] } }).scene.nodes.length);
    expect(await count('few.json')).toBeLessThan(await count('all.json'));
  });

  it('applies --group-by and says so on stderr', async () => {
    const result = await runCli(['layout', SNAPSHOT, '--group-by', 'account,region', '-o', join(temp.path, 'g.json')]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('group by account,region');
  });

  it('refuses a --group-by that names no key', async () => {
    const result = await runCli(['layout', SNAPSHOT, '--group-by', ' ']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--group-by/);
  });

  it('says a view was not applied when the input is already a scene', async () => {
    const scene = join(temp.path, 'scene.json');
    expect((await runCli(['layout', SNAPSHOT, '-o', scene])).exitCode).toBe(0);

    const result = await runCli(['layout', scene, '--filter', 'kind=vpc']);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('already a scene');
  });
});

describe('cloudmap render', () => {
  it('renders deterministic SVG (same bytes on two runs) with no script and no external reference', async () => {
    const [first, second] = await Promise.all([
      runCli(['render', SNAPSHOT, '--format', 'svg']),
      runCli(['render', SNAPSHOT, '--format', 'svg']),
    ]);
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toBe(second.stdout);
    expect(first.stdout.startsWith('<svg')).toBe(true);
    expect(first.stdout).toContain('cm-container');
    expect(first.stdout).not.toMatch(/<script|javascript:|https?:\/\/(?!www\.w3\.org)/);
  });

  it('draws the topology of the golden: every container, node and edge', async () => {
    const result = await runCli(['render', SNAPSHOT, '--format', 'svg']);
    expect(result.exitCode).toBe(0);
    expect(`${topologyOf(result.stdout)}\n`).toBe(await readFile(golden('render-aws-small.topology.txt'), 'utf8'));
  });

  it('writes the same bytes to -o as to stdout', async () => {
    const out = join(temp.path, 'map.svg');
    const [piped, written] = await Promise.all([
      runCli(['render', SNAPSHOT, '--format', 'svg']),
      runCli(['render', SNAPSHOT, '--format', 'svg', '-o', out]),
    ]);
    expect(written.exitCode).toBe(0);
    expect(written.stdout).toBe('');
    expect((await readFile(out, 'utf8')).trimEnd()).toBe(piped.stdout);
    expect((await stat(out)).size).toBeGreaterThan(0);
  });

  it('renders a scene as JSON and accepts that scene back as input', async () => {
    const scene = join(temp.path, 'scene.json');
    const first = await runCli(['render', SNAPSHOT, '--format', 'json', '-o', scene]);
    expect(first.exitCode).toBe(0);

    const second = await runCli(['render', scene, '--format', 'svg']);
    expect(second.exitCode).toBe(0);
    expect(second.stdout.startsWith('<svg')).toBe(true);
  });

  it('writes drawio as an mxfile document', async () => {
    const result = await runCli(['render', SNAPSHOT, '--format', 'drawio']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/<mxfile/);
  });

  it('writes d2 and mermaid as text on stdout', async () => {
    for (const format of ['d2', 'mermaid']) {
      const result = await runCli(['render', SNAPSHOT, '--format', format]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim().length).toBeGreaterThan(0);
    }
  });

  it('refuses an unknown format and lists the ones it can write', async () => {
    const result = await runCli(['render', SNAPSHOT, '--format', 'ascii']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/svg/);
  });

  it('renders a filtered view: fewer containers than the unfiltered SVG', async () => {
    const [all, filtered] = await Promise.all([
      runCli(['render', SNAPSHOT, '--format', 'svg']),
      runCli(['render', SNAPSHOT, '--format', 'svg', '--filter', 'kind=vpc']),
    ]);
    expect(filtered.exitCode).toBe(0);
    expect(filtered.stderr).toContain('filter kind=vpc');
    expect((filtered.stdout.match(/cm-node/g) ?? []).length).toBeLessThan((all.stdout.match(/cm-node/g) ?? []).length);
  });

  it('requires -o for png (binary output is never piped to a terminal)', async () => {
    const result = await runCli(['render', SNAPSHOT, '--format', 'png']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/-o|--out/);
  });
});

/** Raster size a PNG announces in its IHDR chunk. */
const rasterSize = (png: Buffer): { readonly width: number; readonly height: number } => ({
  width: png.readUInt32BE(16),
  height: png.readUInt32BE(20),
});

/** The same scene with every coordinate multiplied, so it is far larger than the cap. */
const enlarge = (document: string, factor: number): string => {
  const scale = (_key: string, value: unknown): unknown => (typeof value === 'number' ? value * factor : value);
  const parsed = JSON.parse(document) as { scene: unknown };
  return JSON.stringify({ ...parsed, scene: JSON.parse(JSON.stringify(parsed.scene, scale)) as unknown });
};

describe('cloudmap render --format png', () => {
  it('writes a raster inside the documented cap and reports its size', async () => {
    const out = join(temp.path, 'map.png');
    const result = await runCli(['render', SNAPSHOT, '--format', 'png', '-o', out]);
    expect(result.exitCode).toBe(0);

    const size = rasterSize(await readFile(out));
    expect(size.width).toBeGreaterThan(0);
    expect(result.stderr).toContain(`${String(size.width)}x${String(size.height)} px`);
    expect(result.stderr).not.toContain('downscaled');
  });

  it('downscales a scene laid out larger than the cap, and says so instead of doing it silently', async () => {
    const scene = join(temp.path, 'scene.json');
    expect((await runCli(['render', SNAPSHOT, '--format', 'json', '-o', scene])).exitCode).toBe(0);
    const big = join(temp.path, 'big.json');
    await writeFile(big, enlarge(await readFile(scene, 'utf8'), 20), 'utf8');

    const out = join(temp.path, 'big.png');
    const result = await runCli(['render', big, '--format', 'png', '-o', out]);
    expect(result.exitCode).toBe(0);

    const size = rasterSize(await readFile(out));
    expect(Math.max(size.width, size.height)).toBe(4096);
    expect(result.stderr).toContain(`${String(size.width)}x${String(size.height)} px`);
    expect(result.stderr).toMatch(/downscaled to \d+% to fit the 4096 px cap/);
  });
});
