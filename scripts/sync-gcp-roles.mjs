#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Writes `deploy/gcp-cloud-run-job/roles.auto.tfvars.json` from the engine's own
 * grant document, so the Terraform module binds exactly the roles
 * `cloudmap policy gcp` prints and cannot drift from them.
 *
 * Run it after editing `packages/cloudmap/src/policy/gcp.yaml`.
 * `packages/cloudmap/src/policy/gcp.test.ts` fails when the two disagree.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const yamlPath = join(rootDir, 'packages/cloudmap/src/policy/gcp.yaml');
const outPath = join(rootDir, 'deploy/gcp-cloud-run-job/roles.auto.tfvars.json');

/** Reads the `roles:` list of the shipped grant; comments and blank lines are ignored. */
export const rolesOf = (yaml) => {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => line.trim() === 'roles:');
  if (start < 0) throw new Error('the shipped Google Cloud grant has no `roles:` list');
  const roles = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (!trimmed.startsWith('- ')) break;
    roles.push(trimmed.slice(2).trim());
  }
  return roles;
};

const roles = rolesOf(readFileSync(yamlPath, 'utf8'));
writeFileSync(outPath, `${JSON.stringify({ agent_roles: roles }, null, 2)}\n`);
console.log(`[ok] ${outPath} <- ${roles.join(', ')}`);
