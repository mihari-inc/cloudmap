// SPDX-License-Identifier: MIT
/**
 * The out-of-process parser: located, verified against `tools.manifest.json`, and REFUSED
 * when this build cannot prove which binary it is about to execute.
 *
 * Every binary here is a STUB this test writes itself. Nothing is downloaded, and nothing
 * a third party published is ever executed by the suite.
 */
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { tempDir } from '../testing.js';
import { E_TOOL_FAILED, E_TOOL_MISSING, E_TOOL_TAMPERED, E_TOOL_UNVERIFIED, digestOfFile, readToolPin, resolveTool, runHcl2json, whichTool } from './hcl-tool.js';

const posix = process.platform !== 'win32';

/** A stub `hcl2json` that prints `output` whatever it is asked to convert. */
const stubTool = async (dir: string, output: string, exitCode = 0): Promise<string> => {
  const path = join(dir, 'hcl2json');
  await writeFile(path, `#!/bin/sh\ncat <<'JSON'\n${output}\nJSON\nexit ${String(exitCode)}\n`, 'utf8');
  await chmod(path, 0o755);
  return path;
};

describe('readToolPin', () => {
  it('reads the hcl2json entry the shipped manifest declares', () => {
    const pin = readToolPin('hcl2json');
    expect(pin.name).toBe('hcl2json');
    expect(pin.license).toBe('MIT');
    expect(pin.source).toMatch(/tmccombs/);
  });

  it('reports the shipped manifest as UNPINNED, because the sha256 fields are still empty', () => {
    // This is the state `tools.manifest.json` documents: an empty sha256 means the version
    // is not pinned yet and the tool is unverified. Pinning is a maintainer's action.
    expect(readToolPin('hcl2json').sha256).toBe('');
    expect(readToolPin('hcl2json').version).toBe('');
  });

  it('refuses a tool the manifest does not declare', () => {
    expect(() => readToolPin('not-a-declared-tool')).toThrow(/tools\.manifest\.json/);
  });
});

describe('resolveTool', () => {
  it.skipIf(!posix)('refuses an unverified binary unless the operator opts out, and names what they accept', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, '{}');
      const pin = { ...readToolPin('hcl2json'), sha256: '' };
      await expect(resolveTool({ pin, lookup: () => binary })).rejects.toMatchObject({ code: E_TOOL_UNVERIFIED });
      await expect(resolveTool({ pin, lookup: () => binary })).rejects.toThrow(/--allow-unverified-tool/);
      const allowed = await resolveTool({ pin, lookup: () => binary, allowUnverified: true });
      expect(allowed).toMatchObject({ path: binary, verified: false });
      expect(allowed.reason).toMatch(/pins no sha256/);
    } finally {
      await dir.cleanup();
    }
  });

  it.skipIf(!posix)('accepts a binary whose digest is the pinned one, with no opt-out needed', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, '{}');
      const pin = { ...readToolPin('hcl2json'), version: 'v0.6.9', sha256: await digestOfFile(binary) };
      const resolved = await resolveTool({ pin, lookup: () => binary });
      expect(resolved).toMatchObject({ path: binary, verified: true });
    } finally {
      await dir.cleanup();
    }
  });

  it.skipIf(!posix)('refuses a MISMATCHED digest even with the opt-out: that is a different binary, not an unpinned one', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, '{}');
      const pin = { ...readToolPin('hcl2json'), version: 'v0.6.9', sha256: 'a'.repeat(64) };
      await expect(resolveTool({ pin, lookup: () => binary, allowUnverified: true })).rejects.toMatchObject({ code: E_TOOL_TAMPERED });
    } finally {
      await dir.cleanup();
    }
  });

  it('refuses when the binary is nowhere to be found, and never offers to fetch one', async () => {
    const pin = readToolPin('hcl2json');
    const error = await resolveTool({ pin, lookup: () => undefined }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: E_TOOL_MISSING });
    // The refusal points at the operator's own package manager and offers no fetch of its own.
    expect(String(error)).toMatch(/never downloads a binary/);
    expect(String(error)).not.toMatch(/curl|wget|tar -|\.tar\.gz|\.zip/i);
  });
});

describe('whichTool', () => {
  it.skipIf(!posix)('finds an executable on the PATH it is given, and nothing elsewhere', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, '{}');
      expect(whichTool('hcl2json', dir.path)).toBe(binary);
      expect(whichTool('hcl2json', join(dir.path, 'nowhere'))).toBeUndefined();
    } finally {
      await dir.cleanup();
    }
  });
});

describe('runHcl2json', () => {
  it.skipIf(!posix)('converts a file out of process and parses what the tool wrote', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, '{"resource":{"aws_vpc":{"main":[{"cidr_block":"10.0.0.0/16"}]}}}');
      await mkdir(join(dir.path, 'tf'), { recursive: true });
      const tf = join(dir.path, 'tf', 'main.tf');
      await writeFile(tf, 'resource "aws_vpc" "main" {}\n', 'utf8');
      const read = await runHcl2json(binary, tf);
      expect(read).toMatchObject({ resource: { aws_vpc: { main: [{ cidr_block: '10.0.0.0/16' }] } } });
    } finally {
      await dir.cleanup();
    }
  });

  it.skipIf(!posix)('reports what the tool printed when it fails, instead of pretending the file was empty', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, 'boom', 2);
      const tf = join(dir.path, 'main.tf');
      await writeFile(tf, 'resource {\n', 'utf8');
      await expect(runHcl2json(binary, tf)).rejects.toMatchObject({ code: E_TOOL_FAILED });
    } finally {
      await dir.cleanup();
    }
  });

  it.skipIf(!posix)('refuses output that is not JSON rather than guessing', async () => {
    const dir = await tempDir();
    try {
      const binary = await stubTool(dir.path, 'not json at all');
      const tf = join(dir.path, 'main.tf');
      await writeFile(tf, '\n', 'utf8');
      await expect(runHcl2json(binary, tf)).rejects.toMatchObject({ code: E_TOOL_FAILED });
    } finally {
      await dir.cleanup();
    }
  });
});
