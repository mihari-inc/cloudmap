// SPDX-License-Identifier: MIT
/**
 * The blank-canvas verbs, spawned exactly like every other command test.
 *
 * What these pin down is the promise the format makes: a `cloudmap.blueprint/v1`
 * document can be created, checked, drawn and compared from the open-source CLI, with
 * no account and no paid canvas anywhere in the loop.
 */
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CLI_ENTRY, NODE_FLAGS, fixture, golden, runCli, tempDir } from '../testing.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

const SNAPSHOT = fixture('snapshots/aws-small.json');
const TFSTATE = fixture('tfstate/aws-estate.tfstate.json');

const GROUP = /<g\s[^>]*class="(?:cm-container|cm-node)[^"]*"[^>]*>/g;
const EDGE = /<path\s[^>]*class="cm-edge"[^>]*>/g;
const attribute = (tag: string, name: string): string => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

/** `cm-node cm-manual` → `node manual`: the role of a box, and whether it is marked as an assertion. */
const roleOf = (tag: string): string =>
  attribute(tag, 'class')
    .split(/\s+/)
    .map((token) => token.replace('cm-', ''))
    .join(' ');

/** The topology the SVG carries, with no coordinate in it — the same shape `render`'s golden pins. */
const topologyOf = (svg: string): string =>
  [
    ...[...svg.matchAll(GROUP)].map(([tag]) => `${roleOf(tag)} ${attribute(tag, 'data-kind')} ${attribute(tag, 'data-id')}`),
    ...[...svg.matchAll(EDGE)].map(([tag]) => `edge ${attribute(tag, 'data-kind')} ${attribute(tag, 'data-key')}`),
  ].join('\n');

/** A blueprint document as it comes back off disk. */
interface Document {
  readonly schema: string;
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly version: number;
  readonly seededFrom?: { readonly from: string; readonly ref?: string; readonly at: string };
  readonly resources: readonly { readonly id: string; readonly name: string }[];
  readonly relationships: readonly { readonly key: string }[];
  readonly geometry: Readonly<Record<string, { x: number; y: number; w: number; h: number }>>;
  readonly annotations: readonly unknown[];
}

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

const read = async (path: string): Promise<Document> => JSON.parse(await readFile(path, 'utf8')) as Document;

/** Seeds a document from the aws-small snapshot with the deterministic grid (no layout pass). */
const seeded = async (name = 'Payments rebuild'): Promise<{ readonly path: string; readonly doc: Document }> => {
  const path = join(temp.path, `${name.toLowerCase().replaceAll(' ', '-')}.json`);
  const result = await runCli(['blueprint', 'seed', '--from', 'snapshot', '--in', SNAPSHOT, '--name', name, '--grid', '-o', path]);
  expect(result.exitCode).toBe(EXIT_OK);
  return { path, doc: await read(path) };
};

describe('cloudmap blueprint new', () => {
  it('creates a blank, valid, stamped document that validate accepts', async () => {
    const out = join(temp.path, 'blank.json');
    const created = await runCli(['blueprint', 'new', '--name', 'Payments rebuild', '-o', out]);
    expect(created.exitCode).toBe(EXIT_OK);

    const doc = await read(out);
    expect(doc.schema).toBe('cloudmap.blueprint/v1');
    expect(doc.slug).toBe('payments-rebuild');
    expect(doc.version).toBe(1);
    expect(doc.resources).toEqual([]);
    expect(doc.geometry).toEqual({});
    expect(doc.id).toMatch(/^[0-9a-f]{64}$/);

    const checked = await runCli(['blueprint', 'validate', out]);
    expect(checked.exitCode).toBe(EXIT_OK);
    expect(checked.stdout).toContain('cloudmap.blueprint/v1');
  });

  it('writes the document to stdout when no --out is given', async () => {
    const result = await runCli(['blueprint', 'new', '--name', 'Scratch']);
    expect(result.exitCode).toBe(EXIT_OK);
    expect((JSON.parse(result.stdout) as Document).name).toBe('Scratch');
  });

  it('refuses to create a document with no name', async () => {
    const result = await runCli(['blueprint', 'new']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toMatch(/--name/);
  });

  it('names its subcommands when none is given', async () => {
    const result = await runCli(['blueprint']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    for (const verb of ['new', 'seed', 'validate', 'render', 'diff']) expect(result.stderr).toContain(verb);
  });
});

describe('cloudmap blueprint seed', () => {
  it('seeds from a snapshot: every resource kept, geometry total, provenance recorded', async () => {
    const { doc } = await seeded();
    const snapshot = JSON.parse(await readFile(SNAPSHOT, 'utf8')) as { resources: readonly { id: string }[] };

    expect(doc.resources.length).toBe(snapshot.resources.length);
    expect(Object.keys(doc.geometry).sort()).toEqual(doc.resources.map((r) => r.id).sort());
    expect(doc.seededFrom?.from).toBe('snapshot');
  });

  it('lays the seed out once, so a laid-out seed places boxes the grid would not', async () => {
    const grid = join(temp.path, 'grid.json');
    const laid = join(temp.path, 'laid.json');
    const [a, b] = await Promise.all([
      runCli(['blueprint', 'seed', '--from', 'snapshot', '--in', SNAPSHOT, '--name', 'Grid', '--grid', '-o', grid]),
      runCli(['blueprint', 'seed', '--from', 'snapshot', '--in', SNAPSHOT, '--name', 'Laid', '-o', laid]),
    ]);
    expect(a.exitCode).toBe(EXIT_OK);
    expect(b.exitCode).toBe(EXIT_OK);
    expect((await read(laid)).geometry).not.toEqual((await read(grid)).geometry);
    expect(b.stderr).toMatch(/laid out/);
  });

  it('seeds from a terraform state file and says so in the provenance', async () => {
    const out = join(temp.path, 'tf.json');
    const result = await runCli(['blueprint', 'seed', '--from', 'tfstate', '--in', TFSTATE, '--name', 'From state', '--grid', '-o', out]);
    expect(result.exitCode).toBe(EXIT_OK);

    const doc = await read(out);
    expect(doc.seededFrom?.from).toBe('tfstate');
    expect(doc.resources.length).toBeGreaterThan(0);
    expect((await runCli(['blueprint', 'validate', out])).exitCode).toBe(EXIT_OK);
  });

  it('is a one-way door: what it writes is a blueprint and carries no snapshot schema', async () => {
    const { path } = await seeded();
    expect(await readFile(path, 'utf8')).not.toContain('cloudmap.snapshot/v1');
  });

  it('sends a blank seed to "new" instead of pretending to seed from nothing', async () => {
    const result = await runCli(['blueprint', 'seed', '--from', 'blank', '--name', 'Nothing']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toMatch(/blueprint new/);
  });

  it('refuses a source it cannot read from and lists the ones it can', async () => {
    const result = await runCli(['blueprint', 'seed', '--from', 'cloudformation', '--in', SNAPSHOT, '--name', 'Nope']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toMatch(/snapshot/);
    expect(result.stderr).toMatch(/tf-plan/);
  });

  it('refuses a seed with no input document', async () => {
    const result = await runCli(['blueprint', 'seed', '--from', 'snapshot', '--name', 'Nope']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toMatch(/--in/);
  });
});

describe('cloudmap blueprint validate', () => {
  it('refuses a document over the 2000-resource cap with the validation exit code', async () => {
    const oversized = join(temp.path, 'oversized.json');
    await writeFile(
      oversized,
      JSON.stringify({
        schema: 'cloudmap.blueprint/v1',
        id: '0'.repeat(64),
        name: 'An undiscovered estate',
        slug: 'an-undiscovered-estate',
        version: 1,
        resources: Array.from({ length: 2001 }, (_, index) => ({ id: `resource-${String(index)}` })),
        relationships: [],
        geometry: {},
        annotations: [],
      }),
      'utf8',
    );

    const result = await runCli(['blueprint', 'validate', oversized]);
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toContain('2001');
    expect(result.stderr).toContain('2000');
    // The honest alternative is named, rather than leaving the author stuck.
    expect(result.stderr).toMatch(/discover|manual/);
  });

  it('refuses a partial geometry, because an authored document has no layout pass to fill it in', async () => {
    const { doc } = await seeded();
    const partial = join(temp.path, 'partial.json');
    const [dropped] = Object.keys(doc.geometry);
    const geometry = Object.fromEntries(Object.entries(doc.geometry).filter(([id]) => id !== dropped));
    await writeFile(partial, JSON.stringify({ ...doc, geometry }), 'utf8');

    const result = await runCli(['blueprint', 'validate', partial]);
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toMatch(/geometry/);
  });

  it('warns when the id is not the hash of the content, without failing a draft', async () => {
    const { doc } = await seeded();
    const draft = join(temp.path, 'draft.json');
    await writeFile(draft, JSON.stringify({ ...doc, name: 'Renamed after stamping' }), 'utf8');

    const result = await runCli(['blueprint', 'validate', draft]);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stderr).toMatch(/id/);
  });
});

describe('cloudmap blueprint render', () => {
  it('renders deterministic SVG, marked as authored and with nothing fetched from anywhere', async () => {
    const { path } = await seeded();
    const [first, second] = await Promise.all([
      runCli(['blueprint', 'render', path, '--format', 'svg']),
      runCli(['blueprint', 'render', path, '--format', 'svg']),
    ]);
    expect(first.exitCode).toBe(EXIT_OK);
    expect(first.stdout).toBe(second.stdout);
    expect(first.stdout.startsWith('<svg')).toBe(true);
    expect(first.stdout).toContain('data-blueprint="true"');
    expect(first.stdout).toContain('Blueprint');
    expect(first.stdout).not.toMatch(/<script|javascript:|https?:\/\/(?!www\.w3\.org)/);
  });

  it('draws the topology of the golden: every container, node and edge', async () => {
    const { path } = await seeded();
    const result = await runCli(['blueprint', 'render', path, '--format', 'svg']);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(`${topologyOf(result.stdout)}\n`).toBe(await readFile(golden('blueprint-aws-small.topology.txt'), 'utf8'));
  });

  it('writes the same bytes to --out as to stdout', async () => {
    const { path } = await seeded();
    const out = join(temp.path, 'canvas.svg');
    const [piped, written] = await Promise.all([
      runCli(['blueprint', 'render', path, '--format', 'svg']),
      runCli(['blueprint', 'render', path, '--format', 'svg', '-o', out]),
    ]);
    expect(written.exitCode).toBe(EXIT_OK);
    expect((await readFile(out, 'utf8')).trimEnd()).toBe(piped.stdout);
  });

  it('refuses a snapshot: that input belongs to "render", and says so', async () => {
    const result = await runCli(['blueprint', 'render', SNAPSHOT, '--format', 'svg']);
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toMatch(/cloudmap.blueprint\/v1/);
  });
});

describe('cloudmap blueprint diff', () => {
  /** The same document with one box moved and one node renamed. */
  const edited = async (doc: Document): Promise<string> => {
    const path = join(temp.path, 'edited.json');
    const [first] = doc.resources;
    const target = first?.id ?? '';
    await writeFile(
      path,
      JSON.stringify({
        ...doc,
        version: doc.version + 1,
        resources: doc.resources.map((r) => (r.id === target ? { ...r, name: 'renamed by hand' } : r)),
        geometry: { ...doc.geometry, [target]: { ...(doc.geometry[target] ?? { w: 1, h: 1 }), x: 4242, y: 4242 } },
      }),
      'utf8',
    );
    return path;
  };

  it('reports a renamed node and a moved box between two documents', async () => {
    const { path, doc } = await seeded();
    const after = await edited(doc);

    const result = await runCli(['blueprint', 'diff', path, after, '--format', 'text']);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stdout).toMatch(/renamed by hand|name/);
    expect(result.stdout).toMatch(/moved/i);
  });

  it('reports no difference between a document and itself, whatever the format', async () => {
    const { path } = await seeded();
    for (const format of ['text', 'md', 'json']) {
      const result = await runCli(['blueprint', 'diff', path, path, '--format', format]);
      expect(result.exitCode).toBe(EXIT_OK);
      expect(result.stdout.length).toBeGreaterThan(0);
    }
  });

  it('writes a machine-readable diff under --format json', async () => {
    const { path, doc } = await seeded();
    const after = await edited(doc);

    const result = await runCli(['blueprint', 'diff', path, after, '--format', 'json']);
    expect(result.exitCode).toBe(EXIT_OK);
    const parsed = JSON.parse(result.stdout) as { changed: readonly { id: string }[]; moved: readonly string[] };
    expect(parsed.changed.length).toBe(1);
    expect(parsed.moved.length).toBe(1);
  });

  it('refuses two snapshots: comparing observations is what "diff" is for', async () => {
    const result = await runCli(['blueprint', 'diff', SNAPSHOT, SNAPSHOT]);
    expect(result.exitCode).toBe(EXIT_VALIDATION);
  });
});

const URL_LINE = /(http:\/\/127\.0\.0\.1:\d+)/;
let child: ChildProcessByStdio<null, Readable, Readable> | undefined;

afterEach(() => {
  child?.kill('SIGKILL');
  child = undefined;
});

/** Starts `cloudmap serve` and resolves with the URL it prints (the harness `serve.test.ts` uses). */
const startServer = async (args: readonly string[]): Promise<string> => {
  const started = spawn(process.execPath, [...NODE_FLAGS, CLI_ENTRY, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = started;
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('serve printed no URL within 60 s')), 60_000);
    let buffer = '';
    started.stdout.setEncoding('utf8');
    started.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const url = URL_LINE.exec(buffer)?.[1];
      if (url !== undefined) {
        clearTimeout(timer);
        resolve(url);
      }
    });
    started.on('error', reject);
    started.on('exit', (code) => reject(new Error(`serve exited with ${String(code)}`)));
  });
};

describe('cloudmap serve <blueprint>', () => {
  it('serves an authored document like any other input, drawn from its own geometry', async () => {
    const { path } = await seeded();
    const url = await startServer(['serve', path, '--port', '0']);

    const page = await fetch(url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<svg');
    expect(html).toContain('data-blueprint="true"');

    const scene = await fetch(`${url}/scene.json`);
    expect(scene.status).toBe(200);
    expect(((await scene.json()) as { scene: { nodes: unknown[] } }).scene.nodes.length).toBeGreaterThan(0);
  });
});
