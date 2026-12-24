#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * `prepack` hook of every workspace package: copies the root legal files into the
 * package directory so each tarball carries LICENSE, NOTICE and THIRD_PARTY_LICENSES.md.
 * The copies are git-ignored; the root files are the only source of truth.
 *
 * `tools.manifest.json` (the manifest `cloudmap doctor` reads) and
 * `icons.manifest.json` (the vendor-archive pins `cloudmap icons fetch` verifies
 * against) follow the same
 * route, for the packages that list it in their own `files`: the repository root
 * stays the single copy, and the published tarball still carries one.
 */
import { copyFileSync, cpSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LEGAL_FILES = Object.freeze(['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.md']);
/** Root files a package opts into by naming them in its own `files` list. */
const OPT_IN_FILES = Object.freeze(['icons.manifest.json', 'tools.manifest.json']);
/**
 * Root DIRECTORIES a package opts into the same way. `deploy/` is the deployable
 * agent - the Terraform modules, the CloudFormation template and the shared
 * bootstrap - which the CLI tarball ships so that a customer who has installed
 * the CLI already has the templates that deploy it. The repository root stays
 * the single copy; the build scratch each module leaves behind never travels.
 */
const OPT_IN_DIRECTORIES = Object.freeze(['deploy']);
/** Names never copied into a tarball, whatever directory they turn up in. */
const EXCLUDED_FROM_DIRECTORIES = new Set(['.build', '.terraform', 'node_modules']);

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = process.cwd();

/** @returns {readonly string[]} the `files` list of the package being packed. */
const packedFiles = () => {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  return Array.isArray(manifest.files) ? manifest.files : [];
};

const wanted = packedFiles();
const files = [...LEGAL_FILES, ...OPT_IN_FILES.filter((file) => wanted.includes(file))];
const directories = OPT_IN_DIRECTORIES.filter((directory) => wanted.includes(directory));

for (const file of files) copyFileSync(join(rootDir, file), join(packageDir, file));
for (const directory of directories) {
  cpSync(join(rootDir, directory), join(packageDir, directory), {
    recursive: true,
    filter: (source) => !EXCLUDED_FROM_DIRECTORIES.has(source.split('/').at(-1) ?? ''),
  });
}
console.log(`[ok] copied ${[...files, ...directories].join(', ')} into ${packageDir}`);
