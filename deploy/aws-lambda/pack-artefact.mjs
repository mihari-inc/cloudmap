#!/usr/bin/env node
// SPDX-License-Identifier: MIT

/**
 * Packs the release artefact: one Lambda zip, one checksum line, one manifest.
 *
 * WHAT THIS IS FOR, GIVEN THAT THE TERRAFORM MODULE BUILDS ITS OWN BUNDLE.
 * `build-bundle.mjs` explains why a `terraform apply` builds from the npm
 * tarball rather than downloading a zip we published: the tarball is an
 * artefact the customer's own supply chain already watches. That argument holds
 * for Terraform and not for CloudFormation, which has no build step at all — a
 * quick-create stack can only point `Code.S3Bucket` / `Code.S3Key` at bytes
 * somebody published. Those are the bytes this script produces.
 *
 * SO THE ZIP IS ONLY EVER THE QUICK-CREATE PATH'S ARTEFACT, and that path is
 * blocked on a Mihari-owned AWS account for the per-region buckets. Until there
 * is one the zip is built, checksummed
 * and signed on every release, attached to the GitHub release, and published to
 * no bucket. `../aws-cloudformation/PUBLISHING.md` records what the bucket has
 * to be the day it exists.
 *
 * THE BUNDLE IT PACKS IS NOT A SECOND DEFINITION OF THE BUNDLE. Unless handed a
 * staged tree with `--stage`, this script runs `build-bundle.mjs` exactly as
 * Terraform's `data "external"` runs it, with the same query, so the archive
 * holds the same tree an apply would have installed: the pinned tarball, its
 * dependencies, and `bootstrap/index.mjs` as `index.mjs`.
 *
 * Usage:
 *   node pack-artefact.mjs --version 0.1.0 --out dist-artefacts
 *   node pack-artefact.mjs --tarball ./mihari-cloudmap-cli-0.1.0.tgz --version 0.1.0 --out dist-artefacts
 *   node pack-artefact.mjs --stage ./.build/stage --version 0.1.0 --out dist-artefacts
 *
 * Flags: `--version` (required, names the artefact and selects the tarball),
 * `--tarball`, `--integrity`, `--aws-version`, `--sdk-version`, `--build-dir`,
 * `--stage`, `--out` (required). The three version defaults are read from
 * `variables.tf`, so the released zip and a default `terraform apply` bundle
 * the same packages.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectEntries, zipBytes } from './zip.mjs';

const moduleDir = dirname(fileURLToPath(import.meta.url));

/** The one file Lambda resolves `index.handler` from. */
const HANDLER_FILE = 'index.mjs';

/** Flags that take a value; anything else on the command line is a mistake. */
const FLAGS = new Set(['--version', '--tarball', '--integrity', '--aws-version', '--sdk-version', '--build-dir', '--stage', '--out']);

/**
 * @param {readonly string[]} argv
 * @returns {Record<string, string>}
 */
export const parseArgs = (argv) => {
  /** @type {Record<string, string>} */
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!FLAGS.has(flag)) throw new Error(`unknown argument "${flag}"`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    args[flag.slice(2)] = value;
  }
  return args;
};

/**
 * The `default = "..."` of one Terraform variable. Read rather than duplicated:
 * a release that bundled a different AWS SDK from the one an apply installs
 * would be two artefacts wearing one version number.
 *
 * @param {string} text
 * @param {string} name
 * @returns {string}
 */
export const hclDefault = (text, name) => {
  const block = new RegExp(`variable\\s+"${name}"\\s*\\{[\\s\\S]*?\\n\\}`, 'm').exec(text);
  if (block === null) throw new Error(`variables.tf declares no variable "${name}"`);
  const value = /^\s*default\s*=\s*"([^"]*)"/m.exec(block[0]);
  if (value === null) throw new Error(`variable "${name}" has no string default`);
  return value[1];
};

/** Name of the artefact for a version, and the stem of its sidecar files. */
export const artefactBaseName = (version) => `cloudmap-agent-${version}`;

/**
 * Stages the bundle by running the module's own builder, and returns what it
 * printed: the staged directory and the integrity of the tarball it verified.
 *
 * @param {Record<string, string>} args
 * @returns {{ dir: string, integrity: string, version: string }}
 */
const build = (args) => {
  const variables = readFileSync(join(moduleDir, 'variables.tf'), 'utf8');
  const query = {
    version: args.version ?? hclDefault(variables, 'agent_package_version'),
    integrity: args.integrity ?? '',
    tarball: args.tarball === undefined ? '' : resolve(args.tarball),
    aws_version: args['aws-version'] ?? hclDefault(variables, 'aws_package_version'),
    sdk_version: args['sdk-version'] ?? hclDefault(variables, 'sdk_package_version'),
    bootstrap: join(moduleDir, '..', 'bootstrap', HANDLER_FILE),
    build_dir: resolve(args['build-dir'] ?? join(moduleDir, '.build')),
  };
  // stdout is the builder's JSON result and nothing else; its progress is on stderr.
  const output = execFileSync(process.execPath, [join(moduleDir, 'build-bundle.mjs')], { input: JSON.stringify(query), encoding: 'utf8', stdio: ['pipe', 'pipe', 2] });
  return JSON.parse(output);
};

const main = () => {
  const args = parseArgs(process.argv.slice(2));
  const version = args.version;
  if (version === undefined || version === '') throw new Error('--version is required: it names the artefact');
  const out = args.out;
  if (out === undefined || out === '') throw new Error('--out is required');

  const built = args.stage === undefined ? build(args) : { dir: resolve(args.stage), integrity: args.integrity ?? '', version };
  if (!existsSync(join(built.dir, HANDLER_FILE))) {
    throw new Error(`the staged bundle at ${built.dir} has no ${HANDLER_FILE}: Lambda resolves "index.handler" from the archive root, so an archive without it cannot run`);
  }

  const entries = collectEntries(built.dir);
  const bytes = zipBytes(entries);
  const digest = createHash('sha256').update(bytes).digest('hex');

  const base = artefactBaseName(version);
  const directory = resolve(out);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${base}.zip`), bytes);
  // Exactly the line `sha256sum -c` reads: digest, two spaces, file name.
  writeFileSync(join(directory, `${base}.zip.sha256`), `${digest}  ${base}.zip\n`, 'utf8');

  const manifest = {
    name: `${base}.zip`,
    version,
    handler: 'index.handler',
    runtime: 'nodejs22.x',
    sha256: digest,
    sizeBytes: bytes.length,
    entryCount: entries.length,
    // The bill of materials for a binary nobody can diff: every path the
    // archive carries, in the order it carries them.
    entries: entries.map((entry) => entry.name),
    // `sha512-<base64>` of the npm tarball this bundle was built from — the
    // value `agent_package_integrity` pins in the Terraform module.
    packageIntegrity: built.integrity,
  };
  writeFileSync(join(directory, `${base}.manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  // One line of JSON on stdout: what a workflow step reads with `jq`.
  process.stdout.write(`${JSON.stringify({ zip: join(directory, `${base}.zip`), sha256: digest, version, sizeBytes: bytes.length, entryCount: entries.length })}\n`);
};

try {
  main();
} catch (error) {
  process.stderr.write(`[cloudmap] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
