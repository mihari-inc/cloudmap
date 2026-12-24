// SPDX-License-Identifier: MIT

/**
 * The documented examples, executed.
 *
 * Every ```sh block of the two READMEs is extracted and each command line in it
 * is either run against a real fixture or matched by an explicit skip rule. A
 * command that is neither fails the suite, so an example cannot rot and a new
 * one cannot be added without either working or being declared unrunnable.
 */
import { copyFile, cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, runCli, tempDir } from './testing.js';

/** The two READMEs whose examples are executed. */
const READMES: Readonly<Record<string, string>> = Object.freeze({
  'packages/cloudmap/README.md': fileURLToPath(new URL('../../cloudmap/README.md', import.meta.url)),
  'packages/cli/README.md': fileURLToPath(new URL('../README.md', import.meta.url)),
});

/** How each example invokes the CLI in the documentation. */
const INVOCATION = 'npx @mihari/cloudmap-cli ';

/**
 * Commands that cannot run in a test, each with the reason.
 *
 * The list is exhaustive on purpose: anything not matched here and not a CLI
 * invocation is reported as an unrunnable example rather than silently ignored.
 */
const SKIPPED: ReadonlyArray<readonly [RegExp, string]> = Object.freeze([
  [/^npm i /, 'installs a package'],
  [/^terraform /, 'needs the terraform binary'],
  [/^export /, 'a shell assignment, not a command'],
  // The image is built and checked where there is a Docker daemon: the `image` job of
  // ci.yml runs these two scripts on every change.
  [/^sh scripts\/agent-image-(build|test)\.sh\b/, 'needs a Docker daemon; the image CI job runs both'],
  [new RegExp(`^${INVOCATION}push\\b`), 'needs an ingest endpoint'],
  [new RegExp(`^${INVOCATION}discover\\b`), 'needs an installed provider package and a live estate'],
  [new RegExp(`^${INVOCATION}agent\\b`), 'runs until interrupted, against a live estate'],
  [new RegExp(`^${INVOCATION}serve\\b`), 'runs until interrupted'],
  [new RegExp(`^${INVOCATION}price sync\\b`), 'needs the optional @aws-sdk/client-pricing and a vendor endpoint'],
  // The HCL example needs the optional hcl2json binary, which this repository never
  // downloads and the suite never executes: `import-hcl.test.ts` covers the same path
  // against a stub the test writes, using the recorded conversions in `fixtures/hcl/`.
  [new RegExp(`^${INVOCATION}import hcl\\b`), 'needs the optional hcl2json binary, which is never downloaded'],
  // Same for the posture scanners: nothing here executes Prowler or Kubescape. The example
  // that maps an ALREADY-RECORDED document (`--from`) needs no binary, so it is not skipped
  // and does run — `posture.test.ts` covers the rest against a stub the test writes itself.
  [new RegExp(`^${INVOCATION}posture\\b(?!.*--from\\b)`), 'needs the optional prowler or kubescape binary, which is never downloaded'],
]);

/** `import` returns 2 when a coverage row is not `ok`; the document is still written. */
const ACCEPTED_EXITS: readonly number[] = Object.freeze([0, 2]);

/** Code fences whose body is executed: ```sh only. */
const SH_BLOCK = /^```sh$/;

/** Command lines of every ```sh block of `markdown`, comments and blanks removed. */
export const shellLines = (markdown: string): readonly string[] => {
  const lines = markdown.split('\n');
  const collected: string[] = [];
  let inside = false;
  for (const raw of lines) {
    if (raw.startsWith('```')) {
      inside = !inside && SH_BLOCK.test(raw.trimEnd());
      continue;
    }
    const line = raw.trim();
    if (inside && line !== '' && !line.startsWith('#')) collected.push(line);
  }
  return collected;
};

/** Placeholder names the examples use that are not recognised by their extension. */
const PLACEHOLDER_PATHS: ReadonlySet<string> = new Set(['cdk.out']);

const isPlaceholderPath = (argument: string): boolean =>
  argument.endsWith('.json') ||
  argument.endsWith('.svg') ||
  argument.endsWith('.tfstate') ||
  argument.endsWith('.yaml') ||
  argument.endsWith('.yml') ||
  PLACEHOLDER_PATHS.has(argument);

/** Replaces the documented placeholder file names with the fixtures they stand for. */
const withFixtures = (argv: readonly string[], directory: string): readonly string[] =>
  argv.map((argument) => (isPlaceholderPath(argument) ? join(directory, argument) : argument));

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeEach(async () => {
  temp = await tempDir();
  // The placeholder inputs the examples name, as real documents.
  await copyFile(fixture('tfstate/aws-estate.show-plan.json'), join(temp.path, 'plan.json'));
  await copyFile(fixture('tfstate/aws-estate.tfstate.json'), join(temp.path, 'terraform.tfstate'));
  await copyFile(fixture('snapshots/aws-small.json'), join(temp.path, 'graph.json'));
  await copyFile(fixture('snapshots/aws-small.json'), join(temp.path, 'yesterday.json'));
  await copyFile(fixture('snapshots/aws-small.json'), join(temp.path, 'today.json'));
  // `manual apply` and `manual inspect` fold a log; the examples name it `ops.json`.
  await copyFile(fixture('manual/aws-small.ops.json'), join(temp.path, 'ops.json'));
  // `posture --from` maps a document a scanner already wrote; the example names it
  // `prowler-out.ocsf.json`. It is the recorded fixture: no scanner runs in this suite.
  await copyFile(fixture('posture/prowler-aws.ocsf.json'), join(temp.path, 'prowler-out.ocsf.json'));
  // `price` reads a JSON price cache; the examples name it `prices.json`.
  await copyFile(fixture('pricing/aws-small-prices.json'), join(temp.path, 'prices.json'));
  // The three non-Terraform import examples: a template, a cloud assembly, a stack export.
  await copyFile(fixture('cfn/aws-estate.cfn.yaml'), join(temp.path, 'template.yaml'));
  await copyFile(fixture('pulumi/aws-estate.pulumi.json'), join(temp.path, 'export.json'));
  await cp(fixture('cdk/app'), join(temp.path, 'cdk.out'), { recursive: true });
});
afterEach(async () => {
  await temp.cleanup();
});

describe.each(Object.entries(READMES))('%s examples', (name, path) => {
  it('runs every documented command, or declares why it cannot', async () => {
    const lines = shellLines(await readFile(path, 'utf8'));
    expect(lines.length).toBeGreaterThan(0);

    const unrunnable: string[] = [];
    const failures: string[] = [];
    const ran: string[] = [];

    for (const line of lines) {
      if (SKIPPED.some(([pattern]) => pattern.test(line))) continue;
      if (!line.startsWith(INVOCATION)) {
        unrunnable.push(line);
        continue;
      }
      // Everything after a `#` is the explanatory comment of the example.
      const command = (line.slice(INVOCATION.length).split('#')[0] ?? '').trim();
      const result = await runCli(withFixtures(command.split(/\s+/), temp.path));
      ran.push(command);
      if (!ACCEPTED_EXITS.includes(result.exitCode)) {
        failures.push(`${command} → exit ${String(result.exitCode)}: ${result.stderr.trim()}`);
      }
    }

    expect({ name, unrunnable, failures }).toEqual({ name, unrunnable: [], failures: [] });
    // Guard against a skip rule quietly swallowing the whole file.
    expect(ran.length).toBeGreaterThanOrEqual(3);
  });
});

describe('shellLines', () => {
  it('takes only ```sh blocks, and drops comments and blank lines', () => {
    const markdown = ['```sh', '# a comment', 'cloudmap --help', '', '```', 'text', '```ts', 'const a = 1;', '```'].join('\n');
    expect(shellLines(markdown)).toEqual(['cloudmap --help']);
  });
});

describe('README examples', () => {
  it('documents the one-liner the launch checklist mandates', async () => {
    const readme = await readFile(READMES['packages/cloudmap/README.md'] ?? '', 'utf8');
    expect(readme).toContain('npx @mihari/cloudmap-cli import tf --plan plan.json --format svg');
  });

  it('writes an SVG for that one-liner', async () => {
    const out = join(temp.path, 'one-liner.svg');
    const result = await runCli(['import', 'tf', '--plan', join(temp.path, 'plan.json'), '--format', 'svg', '-o', out]);
    expect(ACCEPTED_EXITS).toContain(result.exitCode);
    expect((await readFile(out, 'utf8')).startsWith('<svg')).toBe(true);
  });
});
