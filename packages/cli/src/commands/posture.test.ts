// SPDX-License-Identifier: MIT
/**
 * `cloudmap posture` — the scanner is EXTERNAL, and it is found, verified and only then
 * executed, exactly like the HCL parser.
 *
 * Every binary here is a STUB this test writes itself. Prowler is never run by the suite,
 * nothing is downloaded, and no cloud is ever dialled: the OCSF the stub prints is the
 * recorded fixture under `fixtures/posture/`.
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { fixture, runCli, tempDir } from '../testing.js';

const posix = process.platform !== 'win32';

interface PostureDocument {
  readonly schema: string;
  readonly provider: string;
  readonly source: string;
  readonly checkId: string;
  readonly ranCheckIds: readonly string[];
  readonly findings: readonly { readonly resourceKey: string; readonly fingerprintKey: string; readonly eventCode: string; readonly assetKind: string }[];
  readonly stats: { readonly findings: number; readonly passed: number; readonly unresolved: number; readonly skipped: number };
}

/**
 * A stub `prowler`: it copies the recorded OCSF where the real one would write it, and
 * leaves a marker so a test can prove the binary was NOT executed when it must not be.
 */
const stubProwler = async (dir: string): Promise<string> => {
  const path = join(dir, 'prowler');
  await writeFile(
    path,
    ['#!/bin/sh', 'echo "ran" > "$CLOUDMAP_TEST_MARKER"', '# aws --output-formats json-ocsf --output-directory <dir> --output-filename <name>', 'cp "$CLOUDMAP_TEST_OCSF" "$5/$7.ocsf.json"', ''].join('\n'),
    'utf8',
  );
  await chmod(path, 0o755);
  return path;
};

describe('cloudmap posture --from', () => {
  it('maps a recorded OCSF document onto agent rows without executing anything', async () => {
    const result = await runCli([
      'posture',
      '--provider',
      'aws',
      '--from',
      fixture('posture/prowler-aws.ocsf.json'),
      '--snapshot',
      fixture('snapshots/aws-small.json'),
    ]);
    expect(result.exitCode).toBe(0);
    const document = JSON.parse(result.stdout) as PostureDocument;
    expect(document.schema).toBe('cloudmap.posture/v1');
    expect(document.checkId).toBe('chk-cloud-aws');
    expect(document.ranCheckIds).toEqual(['chk-cloud-aws']);
    expect(document.findings).toHaveLength(4);
    expect(document.findings.every((finding) => finding.assetKind === 'cloud')).toBe(true);
    expect(document.stats).toMatchObject({ findings: 4, passed: 2, unresolved: 1 });
    // The RDS row landed on the box the snapshot already draws, not on an ARN.
    expect(document.findings[0]?.resourceKey).toBe('opg2gf7z5ucez3b7ap4qsycusx');
  });

  it('reads the recorded file and not the tool, even when a binary is sitting right there', async () => {
    const dir = await tempDir();
    try {
      const marker = join(dir.path, 'ran.txt');
      const binary = await stubProwler(dir.path);
      const result = await runCli(['posture', '--provider', 'aws', '--from', fixture('posture/prowler-aws.ocsf.json')], {
        env: { CLOUDMAP_PROWLER: binary, CLOUDMAP_TEST_MARKER: marker, CLOUDMAP_TEST_OCSF: fixture('posture/prowler-aws.ocsf.json') },
      });
      expect(result.exitCode).toBe(0);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await dir.cleanup();
    }
  });

  it('writes the document to --out when asked, and says how many rows it wrote', async () => {
    const dir = await tempDir();
    try {
      const out = join(dir.path, 'posture.json');
      const result = await runCli(['posture', '--provider', 'aws', '--from', fixture('posture/prowler-aws.ocsf.json'), '--out', out]);
      expect(result.exitCode).toBe(0);
      const document = JSON.parse(await readFile(out, 'utf8')) as PostureDocument;
      expect(document.findings).toHaveLength(4);
      expect(result.stderr).toMatch(/4 finding/);
    } finally {
      await dir.cleanup();
    }
  });

  it('maps a Kubescape report through the same mapper', async () => {
    const result = await runCli([
      'posture',
      '--provider',
      'kubernetes',
      '--source',
      'kubescape',
      '--from',
      fixture('posture/kubescape-k8s.report.json'),
      '--snapshot',
      fixture('snapshots/k8s-cluster.json'),
    ]);
    expect(result.exitCode).toBe(0);
    const document = JSON.parse(result.stdout) as PostureDocument;
    expect(document.checkId).toBe('chk-cloud-kubernetes');
    expect(document.findings).toHaveLength(2);
    expect(document.findings.every((finding) => finding.resourceKey.length === 26)).toBe(true);
  });
});

describe('cloudmap posture, running the scanner', () => {
  it.skipIf(!posix)('runs the pinned tool once the operator accepts an unverified one', async () => {
    const dir = await tempDir();
    try {
      const marker = join(dir.path, 'ran.txt');
      const binary = await stubProwler(dir.path);
      const result = await runCli(['posture', '--provider', 'aws', '--allow-unverified-tool'], {
        env: { CLOUDMAP_PROWLER: binary, CLOUDMAP_TEST_MARKER: marker, CLOUDMAP_TEST_OCSF: fixture('posture/prowler-aws.ocsf.json') },
      });
      expect(result.exitCode).toBe(0);
      expect(existsSync(marker)).toBe(true);
      const document = JSON.parse(result.stdout) as PostureDocument;
      expect(document.findings).toHaveLength(4);
      expect(result.stderr).toMatch(/unverified prowler/);
    } finally {
      await dir.cleanup();
    }
  });

  it.skipIf(!posix)('refuses to execute an unverified binary, and does not run it while refusing', async () => {
    const dir = await tempDir();
    try {
      const marker = join(dir.path, 'ran.txt');
      const binary = await stubProwler(dir.path);
      const result = await runCli(['posture', '--provider', 'aws'], {
        env: { CLOUDMAP_PROWLER: binary, CLOUDMAP_TEST_MARKER: marker, CLOUDMAP_TEST_OCSF: fixture('posture/prowler-aws.ocsf.json') },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/--allow-unverified-tool/);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await dir.cleanup();
    }
  });

  it('refuses when no scanner is installed, and never offers to fetch one', async () => {
    const dir = await tempDir();
    try {
      const result = await runCli(['posture', '--provider', 'aws', '--allow-unverified-tool'], {
        env: { CLOUDMAP_PROWLER: join(dir.path, 'absent'), PATH: dir.path },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/never downloads a binary/);
      expect(result.stderr).not.toMatch(/curl|wget|pip install|\.tar\.gz/i);
    } finally {
      await dir.cleanup();
    }
  });
});

describe('cloudmap posture, refusals', () => {
  it('refuses a provider it has no check id for', async () => {
    const result = await runCli(['posture', '--provider', 'oracle', '--from', fixture('posture/prowler-aws.ocsf.json')]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/oracle/);
  });

  it('refuses a source this build does not declare', async () => {
    const result = await runCli(['posture', '--provider', 'aws', '--source', 'scout', '--from', fixture('posture/prowler-aws.ocsf.json')]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/scout/);
  });

  it('refuses a source that cannot scan the requested provider', async () => {
    const result = await runCli(['posture', '--provider', 'aws', '--source', 'kubescape', '--from', fixture('posture/kubescape-k8s.report.json')]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/kubescape/);
  });
});

describe('the shipped manifest', () => {
  // The tracked file, not the git-ignored copy `sync-legal.mjs` leaves beside the package:
  // an entry written in the copy alone passes here and is missing from the published CLI.
  it('declares both scanners UNPINNED, because pinning needs real archive hashes', async () => {
    const manifest = JSON.parse(await readFile(fileURLToPath(new URL('../../../../tools.manifest.json', import.meta.url)), 'utf8')) as {
      readonly tools: readonly { readonly name: string; readonly version: string; readonly license: string; readonly platforms: Record<string, { sha256: string }> }[];
    };
    const byName = new Map(manifest.tools.map((tool) => [tool.name, tool]));
    for (const name of ['prowler', 'kubescape']) {
      const tool = byName.get(name);
      expect(tool, `${name} must be declared in tools.manifest.json`).toBeDefined();
      expect(tool?.license).toBe('Apache-2.0');
      expect(Object.values(tool?.platforms ?? {}).every((platform) => platform.sha256 === '')).toBe(true);
    }
  });

  it('reports both scanners as unverified in doctor, without pretending they are safe', async () => {
    const result = await runCli(['doctor']);
    expect(result.exitCode).toBe(0);
    // Tolerant of a machine that happens to have the scanner installed: what is asserted is
    // the VERDICT, not whether this laptop has it on PATH.
    expect(result.stdout).toMatch(/^\s*prowler\s.*optional, UNVERIFIED/mu);
    expect(result.stdout).toMatch(/^\s*kubescape\s.*optional, UNVERIFIED/mu);
  });
});
