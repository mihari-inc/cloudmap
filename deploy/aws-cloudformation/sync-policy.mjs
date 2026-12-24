// SPDX-License-Identifier: MIT

/**
 * Keeps the inventory policy embedded in `quick-create.yaml` identical to the
 * engine's own `packages/cloudmap/src/policy/aws.json`.
 *
 * WHY A GENERATOR RATHER THAN A CAREFUL COPY. The Terraform modules read the
 * policy at plan time, from the CLI, so they cannot drift. A CloudFormation
 * template is static YAML clicked straight from a link: there is no plan step
 * and nothing to read it with, so the document has to be IN the file. A copy
 * that a human maintains drifts the first time a service is added to the
 * discoverer, and the customer learns about it weeks later through a `denied`
 * coverage row. So the copy is generated, the region it occupies is fenced by
 * markers, and `--check` fails the test suite the moment the two disagree.
 *
 * Usage:
 *   node sync-policy.mjs           rewrite the region from aws.json
 *   node sync-policy.mjs --check   exit 1 when it would change anything
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Fences of the generated region; the markers are part of the template. */
export const BEGIN_MARKER = '        # BEGIN generated from packages/cloudmap/src/policy/aws.json';
export const END_MARKER = '        # END generated from packages/cloudmap/src/policy/aws.json';

const templatePath = fileURLToPath(new URL('./quick-create.yaml', import.meta.url));
const policyPath = fileURLToPath(new URL('../../packages/cloudmap/src/policy/aws.json', import.meta.url));

/**
 * YAML for one scalar or list field of a statement.
 *
 * @param {string} indent
 * @param {string} key
 * @param {unknown} value
 * @returns {string[]}
 */
const field = (indent, key, value) => {
  if (Array.isArray(value)) return [`${indent}${key}:`, ...value.map((entry) => `${indent}  - ${JSON.stringify(entry)}`)];
  return [`${indent}${key}: ${JSON.stringify(value)}`];
};

/**
 * The generated region: one IAM role policy carrying the engine's document.
 *
 * @param {{ Version: string, Statement: readonly Record<string, unknown>[] }} policy
 * @returns {string}
 */
export const renderRegion = (policy) => {
  const lines = [
    BEGIN_MARKER,
    '        # Regenerate with: node deploy/aws-cloudformation/sync-policy.mjs',
    '        - PolicyName: CloudmapInventoryRead',
    '          PolicyDocument:',
    `            Version: ${JSON.stringify(policy.Version)}`,
    '            Statement:',
  ];
  for (const statement of policy.Statement) {
    lines.push(`              - Sid: ${JSON.stringify(statement.Sid)}`);
    lines.push(`                Effect: ${JSON.stringify(statement.Effect)}`);
    lines.push(...field('                ', 'Action', statement.Action));
    lines.push(...field('                ', 'Resource', statement.Resource));
  }
  lines.push(END_MARKER);
  return lines.join('\n');
};

/**
 * @param {string} template
 * @param {string} region
 * @returns {string}
 * @throws {Error} when the markers are missing or out of order
 */
export const replaceRegion = (template, region) => {
  const begin = template.indexOf(BEGIN_MARKER);
  const end = template.indexOf(END_MARKER);
  if (begin < 0 || end < begin) throw new Error('quick-create.yaml has lost its generated-region markers');
  return `${template.slice(0, begin)}${region}${template.slice(end + END_MARKER.length)}`;
};

const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
const current = readFileSync(templatePath, 'utf8');
const wanted = replaceRegion(current, renderRegion(policy));

if (process.argv.includes('--check')) {
  if (current !== wanted) {
    process.stderr.write('[FAIL] quick-create.yaml no longer matches src/policy/aws.json; run: node deploy/aws-cloudformation/sync-policy.mjs\n');
    process.exitCode = 1;
  } else {
    process.stdout.write('[ok] quick-create.yaml carries the engine policy verbatim\n');
  }
} else {
  writeFileSync(templatePath, wanted, 'utf8');
  process.stdout.write(`[ok] wrote the engine policy into ${templatePath}\n`);
}
