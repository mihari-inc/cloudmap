// SPDX-License-Identifier: MIT
/**
 * `manual apply` and `manual inspect`, spawned like every other command test.
 *
 * The op log is written by hand here, as a host would send it: the point of these two
 * verbs is that an annotated map can be folded, read and explained without the product
 * that produced the log.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, runCli, tempDir } from '../testing.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

const SNAPSHOT = fixture('snapshots/aws-small.json');

/** An id of the drawn node: the same 26-character shape an observed resource carries. */
const DRAWN = 'a'.repeat(26);

/** 2026-09-01T08:00:00.000Z: a fixed clock, so an explanation is byte-stable. */
const ENVELOPE = { versionNonce: 7, updated: 1_788_249_600_000, isDeleted: false, actor: 'ana' } as const;

interface SnapshotFile {
  readonly id: string;
  readonly resources: readonly { readonly id: string; readonly name: string }[];
  readonly relationships: readonly { readonly key: string }[];
}

let temp: Awaited<ReturnType<typeof tempDir>>;
let snapshot: SnapshotFile;

beforeEach(async () => {
  temp = await tempDir();
  snapshot = JSON.parse(await readFile(SNAPSHOT, 'utf8')) as SnapshotFile;
});
afterEach(async () => {
  await temp.cleanup();
});

const observed = (index: number): string => snapshot.resources[index]?.id ?? '';

/**
 * A log covering the cases that matter: an override of an observation, a revision that
 * supersedes an earlier one, a withdrawn assertion, a drawn node and a drawn edge.
 */
const logRows = (): readonly unknown[] => [
  { op: 'node.rename', field: 'label', nodeId: observed(0), label: 'first draft', opId: 'rename-1', version: 1, ...ENVELOPE },
  { op: 'node.rename', field: 'label', nodeId: observed(0), label: 'the production account', opId: 'rename-1', version: 2, ...ENVELOPE },
  { op: 'pin.set', field: 'pin', nodeId: observed(1), pin: { x: 120, y: 40 }, opId: 'pin-1', version: 1, ...ENVELOPE },
  { op: 'note.add', field: 'note', nodeId: observed(1), noteId: 'n1', body: 'waiting on the network team', opId: 'note-1', version: 1, ...ENVELOPE },
  { op: 'node.hide', field: 'hidden', nodeId: observed(2), hidden: true, opId: 'hide-1', version: 1, ...ENVELOPE },
  { op: 'node.add', field: 'label', nodeId: DRAWN, label: 'planned cache', kind: 'cache', parentId: null, opId: 'add-1', version: 1, ...ENVELOPE },
  { op: 'edge.add', relType: 'manual:depends_on', from: DRAWN, to: observed(1), opId: 'edge-1', version: 1, ...ENVELOPE },
  { op: 'cost.assume', field: 'costAssumption', nodeId: DRAWN, costAssumption: { monthlyEstimate: 42, currency: 'EUR' }, opId: 'cost-1', version: 1, ...ENVELOPE },
  { op: 'node.rename', field: 'label', nodeId: observed(3), label: 'withdrawn idea', opId: 'gone-1', version: 2, ...ENVELOPE, isDeleted: true },
];

const writeLog = async (rows: readonly unknown[] = logRows()): Promise<string> => {
  const path = join(temp.path, 'ops.json');
  await writeFile(path, JSON.stringify(rows, null, 2), 'utf8');
  return path;
};

/** A node of the composed view as `--format json` writes it. */
interface ViewNode {
  readonly id: string;
  readonly origin: string;
  readonly label: string;
  readonly hidden: boolean;
  readonly owned: readonly string[];
  readonly notes: readonly { readonly body: string }[];
}

describe('cloudmap manual apply', () => {
  it('folds the log onto the snapshot and prints the composed view', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'apply', SNAPSHOT, '--ops', ops]);
    expect(result.exitCode).toBe(EXIT_OK);

    expect(result.stdout).toContain('the production account');
    expect(result.stdout).toContain('planned cache');
    // The superseded revision of the same slot never reaches the view.
    expect(result.stdout).not.toContain('first draft');
    // Nor does a withdrawn assertion.
    expect(result.stdout).not.toContain('withdrawn idea');
    expect(result.stderr).toMatch(/ops/);
  });

  it('writes the view as JSON, an observation plus what the operator asserts over it', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'apply', SNAPSHOT, '--ops', ops, '--format', 'json']);
    expect(result.exitCode).toBe(EXIT_OK);

    const view = JSON.parse(result.stdout) as { nodes: readonly ViewNode[]; edges: readonly { key: string; origin: string }[] };
    expect(view.nodes.length).toBe(snapshot.resources.length + 1);

    const drawn = view.nodes.find((node) => node.id === DRAWN);
    expect(drawn?.origin).toBe('drawn');
    expect(drawn?.label).toBe('planned cache');

    const renamed = view.nodes.find((node) => node.id === observed(0));
    expect(renamed?.origin).toBe('observed');
    expect(renamed?.label).toBe('the production account');
    expect(renamed?.owned).toEqual(['label']);

    expect(view.nodes.find((node) => node.id === observed(1))?.notes[0]?.body).toBe('waiting on the network team');
    expect(view.nodes.find((node) => node.id === observed(2))?.hidden).toBe(true);
    expect(view.edges.some((edge) => edge.origin === 'drawn')).toBe(true);
  });

  it('never turns the fold back into a snapshot: the view carries no snapshot schema', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'apply', SNAPSHOT, '--ops', ops, '--format', 'json']);
    expect(result.stdout).not.toContain('cloudmap.snapshot/v1');
    expect(JSON.parse(result.stdout)).not.toHaveProperty('schema');
  });

  it('writes the view to --out instead of stdout', async () => {
    const ops = await writeLog();
    const out = join(temp.path, 'view.json');
    const result = await runCli(['manual', 'apply', SNAPSHOT, '--ops', ops, '--format', 'json', '-o', out]);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stdout).toBe('');
    expect((JSON.parse(await readFile(out, 'utf8')) as { nodes: unknown[] }).nodes.length).toBeGreaterThan(0);
  });

  it('refuses an op that owns a field outside the closed allowlist', async () => {
    const ops = await writeLog([
      { op: 'node.rename', field: 'state', nodeId: observed(0), label: 'no', opId: 'bad-1', version: 1, ...ENVELOPE },
    ]);
    const result = await runCli(['manual', 'apply', SNAPSHOT, '--ops', ops]);
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toMatch(/field/);
  });

  it('refuses a log that is not a list of ops', async () => {
    const ops = join(temp.path, 'not-a-log.json');
    await writeFile(ops, JSON.stringify({ ops: [] }), 'utf8');
    const result = await runCli(['manual', 'apply', SNAPSHOT, '--ops', ops]);
    expect(result.exitCode).toBe(EXIT_VALIDATION);
    expect(result.stderr).toMatch(/array|list/i);
  });

  it('requires the op log it folds', async () => {
    const result = await runCli(['manual', 'apply', SNAPSHOT]);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toMatch(/--ops/);
  });
});

describe('cloudmap manual inspect', () => {
  it('explains what one op asserts, who asserted it and when', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'pin-1']);
    expect(result.exitCode).toBe(EXIT_OK);

    expect(result.stdout).toContain('pin.set');
    expect(result.stdout).toContain('pin-1');
    expect(result.stdout).toContain('ana');
    expect(result.stdout).toContain(observed(1));
    // The slot is the unit of last-write-wins, so an explanation that omits it is useless.
    expect(result.stdout).toMatch(/slot/i);
    expect(result.stdout).toContain('2026-');
  });

  it('says which revision of an assertion applies, and that the earlier one does not', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'rename-1']);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stdout).toContain('the production account');
    expect(result.stdout).toMatch(/2 revision|revision 2/i);
    expect(result.stdout).toMatch(/applies/i);
  });

  it('says a withdrawn assertion no longer applies', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'gone-1']);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stdout).toMatch(/withdrawn/i);
  });

  it('shows the effect on the observation when a snapshot is given', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'rename-1', '--snapshot', SNAPSHOT]);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stdout).toContain(snapshot.resources[0]?.name ?? '');
    expect(result.stdout).toContain('the production account');
  });

  it('reports a drawn node as having no observation behind it', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'add-1', '--snapshot', SNAPSHOT]);
    expect(result.exitCode).toBe(EXIT_OK);
    expect(result.stdout).toMatch(/drawn|no observation/i);
  });

  it('writes the explanation as JSON', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'note-1', '--format', 'json']);
    expect(result.exitCode).toBe(EXIT_OK);

    const explained = JSON.parse(result.stdout) as { op: string; slot: string; actor: string; applies: boolean; revisions: number };
    expect(explained.op).toBe('note.add');
    expect(explained.actor).toBe('ana');
    expect(explained.applies).toBe(true);
    expect(explained.revisions).toBe(1);
    expect(explained.slot.length).toBeGreaterThan(0);
  });

  it('names the ops it holds when asked for one that is not in the log', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops, '--op', 'nope']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toContain('nope');
    expect(result.stderr).toContain('pin-1');
  });

  it('requires the op to explain', async () => {
    const ops = await writeLog();
    const result = await runCli(['manual', 'inspect', ops]);
    expect(result.exitCode).not.toBe(EXIT_OK);
    expect(result.stderr).toMatch(/--op/);
  });

  it('names its subcommands when none is given', async () => {
    const result = await runCli(['manual']);
    expect(result.exitCode).not.toBe(EXIT_OK);
    for (const verb of ['apply', 'inspect']) expect(result.stderr).toContain(verb);
  });
});
