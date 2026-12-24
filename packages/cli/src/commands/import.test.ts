// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { safeValidateSnapshot } from '@mihari/cloudmap';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, runCli, tempDir } from '../testing.js';

const STATE = fixture('tfstate/aws-estate.tfstate.json');
const SHOW_STATE = fixture('tfstate/aws-estate.show-state.json');
const SHOW_PLAN = fixture('tfstate/aws-estate.show-plan.json');
const CFN_TEMPLATE = fixture('cfn/aws-estate.cfn.yaml');
const PULUMI_EXPORT = fixture('pulumi/aws-estate.pulumi.json');
const PULUMI_LEAKING = fixture('pulumi/plaintext-secrets.pulumi.json');
const CDK_ASSEMBLY = fixture('cdk/app');

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await temp.cleanup();
});

describe('cloudmap import tf', () => {
  it('imports a raw tfstate v4 to a valid declared snapshot on stdout', async () => {
    const result = await runCli(['import', 'tf', '--state', STATE]);
    expect(result.exitCode).toBe(0);

    const validation = safeValidateSnapshot(JSON.parse(result.stdout));
    expect(validation.ok ? [] : validation.issues).toEqual([]);
    expect(validation.ok && validation.snapshot.kind).toBe('declared');
    expect(validation.ok && validation.snapshot.resources.length).toBeGreaterThan(0);
  });

  it('writes the snapshot to -o and keeps stdout empty', async () => {
    const out = join(temp.path, 'graph.json');
    const result = await runCli(['import', 'tf', '--state', STATE, '-o', out]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');

    const written: unknown = JSON.parse(await readFile(out, 'utf8'));
    expect(safeValidateSnapshot(written).ok).toBe(true);
    expect(result.stderr).toMatch(/resources/);
  });

  it('reads `terraform show -json` state and agrees with the raw state', async () => {
    const [raw, show] = await Promise.all([
      runCli(['import', 'tf', '--state', STATE]),
      runCli(['import', 'tf', '--show', SHOW_STATE]),
    ]);
    expect(show.exitCode).toBe(0);
    const a = JSON.parse(raw.stdout) as { id: string };
    const b = JSON.parse(show.stdout) as { id: string };
    expect(b.id).toBe(a.id);
  });

  it('reads a plan and reports the planned changes on stderr, never inside the snapshot', async () => {
    const result = await runCli(['import', 'tf', '--plan', SHOW_PLAN]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toMatch(/plan/i);
    expect(result.stdout).not.toMatch(/"actions"/);
  });

  it('refuses two input flags at once', async () => {
    const result = await runCli(['import', 'tf', '--state', STATE, '--show', SHOW_STATE]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--state|--show/);
  });

  it('refuses an unknown import target', async () => {
    const result = await runCli(['import', 'bicep', '--state', STATE]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/bicep/);
  });

  it('refuses an input flag that belongs to another target', async () => {
    const result = await runCli(['import', 'cfn', '--state', STATE]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--template/);
  });

  it('fails with exit 1 when the file does not exist', async () => {
    const result = await runCli(['import', 'tf', '--state', join(temp.path, 'missing.json')]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/missing\.json/);
  });

  it('renders the imported snapshot straight to SVG with --format svg (the README one-liner)', async () => {
    const result = await runCli(['import', 'tf', '--plan', SHOW_PLAN, '--format', 'svg']);
    expect([0, 2]).toContain(result.exitCode);
    expect(result.stdout.startsWith('<svg')).toBe(true);
    expect(result.stdout).toContain('cm-node');
    expect(result.stdout).not.toMatch(/<script/);
  });

  it('writes the same SVG through -o and keeps stdout empty', async () => {
    const out = join(temp.path, 'map.svg');
    const [piped, written] = await Promise.all([
      runCli(['import', 'tf', '--state', STATE, '--format', 'svg']),
      runCli(['import', 'tf', '--state', STATE, '--format', 'svg', '-o', out]),
    ]);
    expect(written.stdout).toBe('');
    expect((await readFile(out, 'utf8')).trimEnd()).toBe(piped.stdout.trimEnd());
  });

  it('defaults to the snapshot and refuses a format it does not write', async () => {
    const snapshot = await runCli(['import', 'tf', '--state', STATE, '--format', 'json']);
    expect(JSON.parse(snapshot.stdout)).toMatchObject({ kind: 'declared' });

    const bad = await runCli(['import', 'tf', '--state', STATE, '--format', 'ascii']);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stderr).toMatch(/ascii/);
  });

  it('requires -o for png, the same rule render applies', async () => {
    const result = await runCli(['import', 'tf', '--state', STATE, '--format', 'png']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/-o/);
  });
});

describe('cloudmap import cfn | pulumi | cdk', () => {
  it('imports a CloudFormation / SAM template written with short-form intrinsics', async () => {
    const result = await runCli(['import', 'cfn', '--template', CFN_TEMPLATE]);
    expect(result.exitCode).toBe(0);
    const validation = safeValidateSnapshot(JSON.parse(result.stdout));
    expect(validation.ok ? [] : validation.issues).toEqual([]);
    expect(validation.ok && validation.snapshot.resources.length).toBeGreaterThan(0);
  });

  it('imports a Pulumi stack export', async () => {
    const result = await runCli(['import', 'pulumi', '--export', PULUMI_EXPORT]);
    expect(result.exitCode).toBe(0);
    const validation = safeValidateSnapshot(JSON.parse(result.stdout));
    expect(validation.ok ? [] : validation.issues).toEqual([]);
  });

  it('refuses a Pulumi export made with --show-secrets and writes nothing', async () => {
    const result = await runCli(['import', 'pulumi', '--export', PULUMI_LEAKING]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--show-secrets');
    expect(result.stderr).not.toContain('hunter2');
  });

  it('imports a CDK cloud assembly directory', async () => {
    const result = await runCli(['import', 'cdk', '--assembly', CDK_ASSEMBLY]);
    expect(result.exitCode).toBe(0);
    const validation = safeValidateSnapshot(JSON.parse(result.stdout));
    expect(validation.ok ? [] : validation.issues).toEqual([]);
    expect(validation.ok && validation.snapshot.ref).toMatch(/^cdk@/);
  });

  it('renders a template straight to SVG, the same one-liner tf offers', async () => {
    const result = await runCli(['import', 'cfn', '--template', CFN_TEMPLATE, '--format', 'svg']);
    expect([0, 2]).toContain(result.exitCode);
    expect(result.stdout.startsWith('<svg')).toBe(true);
  });
});
