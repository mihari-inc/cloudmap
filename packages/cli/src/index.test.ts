// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { EXIT_ERROR, EXIT_OK, USAGE, COMMAND_NAMES } from './usage.js';
import { runCli } from './testing.js';

describe('cloudmap usage', () => {
  it('lists every shipped command', () => {
    expect([...COMMAND_NAMES]).toEqual([
      'import',
      'validate',
      'diff',
      'layout',
      'render',
      'serve',
      'blueprint',
      'manual',
      'discover',
      'agent',
      'push',
      'keygen',
      'policy',
      'price',
      'posture',
      'icons',
      'doctor',
    ]);
    for (const name of COMMAND_NAMES) expect(USAGE).toContain(`  ${name}`);
  });

  it('never advertises the unrelated bare "npx cloudmap" package', () => {
    expect(USAGE).not.toMatch(/npx cloudmap(?!-)/);
    expect(USAGE).toContain('npx @mihari/cloudmap-cli');
  });

  it('never prints a literal version number in user-facing text', () => {
    expect(USAGE).not.toMatch(/\d+\.\d+\.\d+/);
  });

  it('documents the exit-code table', () => {
    expect(USAGE).toContain('2 partial coverage');
    expect(EXIT_OK).toBe(0);
    expect(EXIT_ERROR).toBe(1);
  });

  it('prints usage on --help and exits 0', async () => {
    const result = await runCli(['--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('npx @mihari/cloudmap-cli');
    expect(result.stdout).toContain('policy');
  });

  it.each(['--version', '-v'])('prints the version of its own package on %s and exits 0', async (flag) => {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { readonly version: string };
    const result = await runCli([flag]);
    expect(result).toMatchObject({ exitCode: 0, stdout: manifest.version, stderr: '' });
    expect(USAGE).toContain(flag);
  });

  it('prints usage with no arguments and exits 0', async () => {
    const result = await runCli([]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Commands:');
  });

  it('rejects an unknown command with exit 1 and names it', async () => {
    const result = await runCli(['inspect', 'aws']);
    expect(result.exitCode).toBe(EXIT_ERROR);
    expect(result.stderr).toMatch(/inspect/);
  });

  it('prints per-command help without running the command', async () => {
    const result = await runCli(['render', '--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/--format/);
  });
});
