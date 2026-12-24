// SPDX-License-Identifier: MIT
/**
 * `cloudmap import hcl --blueprint`: HCL fixtures in, a BLUEPRINT out — never a snapshot.
 *
 * The parser is a three-line stub this test writes, `cat`-ing the recorded `hcl2json`
 * output committed beside the fixtures. Nothing is downloaded and no third-party binary
 * is ever executed by this suite.
 */
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { BLUEPRINT_SCHEMA, safeValidateBlueprint } from '@mihari/cloudmap/blueprint';

import { runCli, tempDir } from '../testing.js';
import { hclAssumptions, readTerraformDirectory } from './import-hcl.js';

const posix = process.platform !== 'win32';
const HCL_DIR = fileURLToPath(new URL('../../../../fixtures/hcl/', import.meta.url));

/** A stub `hcl2json`: prints the recorded conversion of the file it is handed. */
const stubTool = async (dir: string): Promise<string> => {
  const path = join(dir, 'hcl2json');
  await writeFile(path, '#!/bin/sh\ncat "$(dirname "$1")/recorded/$(basename "$1").json"\n', 'utf8');
  await chmod(path, 0o755);
  return path;
};

const importHclCli = async (args: readonly string[], binary: string) =>
  await runCli(['import', 'hcl', '--dir', HCL_DIR, ...args], { env: { CLOUDMAP_HCL2JSON: binary } });

describe('readTerraformDirectory', () => {
  it('reads every .tf file of the directory, sorted, because a module is a directory', async () => {
    expect(await readTerraformDirectory(HCL_DIR)).toEqual([join(HCL_DIR, 'main.tf'), join(HCL_DIR, 'variables.tf')]);
  });

  it('refuses a directory with no .tf file in it', async () => {
    const dir = await tempDir();
    try {
      await expect(readTerraformDirectory(dir.path)).rejects.toThrow(/\.tf/);
    } finally {
      await dir.cleanup();
    }
  });
});

describe('hclAssumptions', () => {
  it('states the unknown instead of guessing an expansion', () => {
    const [assumption] = hclAssumptions(
      [{ address: 'aws_instance.web', kind: 'count', expression: '${var.web_count}', file: 'main.tf' }],
      new Map([['aws_instance.web', 'r1']]),
    );
    expect(assumption?.id).toBe('hcl:count:aws_instance.web');
    expect(assumption?.resourceId).toBe('r1');
    expect(assumption?.value).toContain('${var.web_count}');
    expect(assumption?.value).toMatch(/unknown until Terraform runs/);
  });

  it('records a module call as unexpanded rather than dropping it silently', () => {
    const [assumption] = hclAssumptions([{ address: 'module.logging', kind: 'module', expression: './modules/logging', file: 'main.tf' }], new Map());
    expect(assumption?.value).toContain('./modules/logging');
    expect(assumption?.resourceId).toBeUndefined();
  });
});

describe.skipIf(!posix)('cloudmap import hcl', () => {
  it('refuses to run an unverified parser, and says what the opt-out accepts', async () => {
    const dir = await tempDir();
    try {
      const result = await importHclCli(['--blueprint', '--name', 'Prod network', '--grid'], await stubTool(dir.path));
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/--allow-unverified-tool/);
      expect(result.stdout).toBe('');
    } finally {
      await dir.cleanup();
    }
  });

  it('refuses to import HCL as a snapshot, and explains that source code is not an observation', async () => {
    const dir = await tempDir();
    try {
      const result = await importHclCli(['--allow-unverified-tool', '--name', 'Prod network'], await stubTool(dir.path));
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/--blueprint/);
      expect(result.stderr).toMatch(/not an observation|blueprint/i);
      expect(result.stdout).not.toMatch(/cloudmap\.snapshot/);
    } finally {
      await dir.cleanup();
    }
  });

  it('refuses to draw: a document is not a diagram, and says which command draws one', async () => {
    const dir = await tempDir();
    try {
      const result = await importHclCli(['--blueprint', '--allow-unverified-tool', '--name', 'Prod network', '--format', 'svg'], await stubTool(dir.path));
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/blueprint render/);
    } finally {
      await dir.cleanup();
    }
  });

  it('refuses a flag that belongs to a snapshot target instead of quietly ignoring it', async () => {
    const dir = await tempDir();
    try {
      const result = await importHclCli(['--blueprint', '--allow-unverified-tool', '--name', 'Prod network', '--plan', 'plan.json'], await stubTool(dir.path));
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/--plan/);
    } finally {
      await dir.cleanup();
    }
  });

  it('writes a valid blueprint whose provenance says hcl', async () => {
    const dir = await tempDir();
    try {
      const out = join(dir.path, 'design.json');
      const result = await importHclCli(
        ['--blueprint', '--allow-unverified-tool', '--name', 'Prod network', '--grid', '-o', out],
        await stubTool(dir.path),
      );
      expect(result.exitCode).toBe(0);
      const document: unknown = JSON.parse(await readFile(out, 'utf8'));
      const parsed = safeValidateBlueprint(document);
      expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.issues)).toBe(true);
      expect((document as { schema: string }).schema).toBe(BLUEPRINT_SCHEMA);
      expect((document as { seededFrom: { from: string } }).seededFrom.from).toBe('hcl');
    } finally {
      await dir.cleanup();
    }
  });

  it('draws one node per block and records what it could not resolve', async () => {
    const dir = await tempDir();
    try {
      const out = join(dir.path, 'design.json');
      await importHclCli(['--blueprint', '--allow-unverified-tool', '--name', 'Prod network', '--grid', '-o', out], await stubTool(dir.path));
      const document = JSON.parse(await readFile(out, 'utf8')) as {
        resources: readonly { name: string }[];
        assumptions?: readonly { id: string; value: string }[];
        geometry: Readonly<Record<string, unknown>>;
      };
      expect(document.resources.map((r) => r.name).sort()).toEqual(['main', 'private', 'web']);
      // No guessed expansion: never web[0], never private["a"].
      expect(document.resources.filter((r) => /[[\]]/.test(r.name))).toEqual([]);
      expect((document.assumptions ?? []).map((a) => a.id).sort()).toEqual([
        'hcl:count:aws_instance.web',
        'hcl:data:data.aws_ami.ubuntu',
        'hcl:for_each:aws_subnet.private',
        'hcl:module:module.logging',
      ]);
      // Geometry is TOTAL: every resource has a box the moment the document exists.
      expect(Object.keys(document.geometry)).toHaveLength(document.resources.length);
    } finally {
      await dir.cleanup();
    }
  });

  it('tells the operator, on stderr, that raw HCL is the least reliable of the three artefacts', async () => {
    const dir = await tempDir();
    try {
      const result = await importHclCli(
        ['--blueprint', '--allow-unverified-tool', '--name', 'Prod network', '--grid', '-o', join(dir.path, 'design.json')],
        await stubTool(dir.path),
      );
      expect(result.stderr).toMatch(/terraform show -json/);
      expect(result.stderr).toMatch(/unverified/);
    } finally {
      await dir.cleanup();
    }
  });
});
