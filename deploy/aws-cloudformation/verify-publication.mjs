#!/usr/bin/env node
// SPDX-License-Identifier: MIT

/**
 * The guard on publishing the agent artefact to a per-region bucket.
 *
 * WHY A GUARD AT ALL — the one fact that shapes everything here:
 * **CloudFormation verifies neither a cosign signature nor a checksum when it
 * fetches `Code.S3Bucket` / `Code.S3Key`.** It reads whatever bytes S3 hands
 * back, and creates the customer's IAM role and Lambda from them. The release
 * pipeline can sign the zip all it likes; on the quick-create path nothing
 * checks that signature. The only integrity control left is IMMUTABILITY:
 *
 *   - the bucket versioned, with Object Lock in COMPLIANCE mode and MFA delete,
 *     so a published object cannot be replaced or deleted — not by a leaked
 *     pipeline credential, not by an account administrator, not by us;
 *   - the template pinned to one `S3ObjectVersion`, so the stack deploys the
 *     bytes that were reviewed rather than whatever is at the key today;
 *   - the template itself served from a versioned path whose URL embeds the
 *     version, so a quick-create link cannot silently start serving a different
 *     template to the same customers.
 *
 * WHY IT IS A PURE FUNCTION OVER JSON. Everything it checks is an answer some
 * AWS call already returned — `put-object`, `get-bucket-versioning`,
 * `get-object-lock-configuration`. Taking those answers as a document means the
 * assertions are testable today, from fixtures, with no account, no credential
 * and no network; and the day the account exists the CI job that feeds it
 * real answers is a secret away rather than a rediscovery of what to assert.
 *
 * Usage:  node verify-publication.mjs <descriptor.json | ->
 *
 * The descriptor, all fields required:
 *   { version, region, bucket,
 *     artefact:  { key, versionId, sha256 },
 *     template:  { key, versionId, sha256, url },
 *     manifest:  { agentObjectVersion, agentSha256, templateVersionId },
 *     bucketVersioning: <get-bucket-versioning output>,
 *     objectLock:       <get-object-lock-configuration output> }
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_FILE = 'quick-create.yaml';

const HEX_64 = /^[0-9a-f]{64}$/;

/**
 * @param {unknown} value
 * @param {string} path dotted path, for the failure message
 * @returns {Record<string, unknown>}
 */
const object = (value, path) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${path} is missing or is not an object`);
  return /** @type {Record<string, unknown>} */ (value);
};

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @returns {string} the value, or `''` when absent — every check states its own
 *                   failure, so a missing field must not throw here
 */
const text = (source, key) => (typeof source[key] === 'string' ? /** @type {string} */ (source[key]) : '');

/**
 * Every property the publication must have, checked in full: a run that stops
 * at the first failure makes fixing the bucket a sequence of round trips.
 *
 * @param {Record<string, unknown>} descriptor
 * @param {string} templateText the template as it exists in this repository
 * @returns {readonly string[]} one message per broken property; empty is a pass
 */
export const verifyPublication = (descriptor, templateText) => {
  /** @type {string[]} */
  const failures = [];
  const fail = (message) => failures.push(message);

  const version = text(descriptor, 'version');
  if (version === '') fail('version is missing: the artefact has no release to belong to');

  const artefact = object(descriptor.artefact, 'artefact');
  const template = object(descriptor.template, 'template');
  const manifest = object(descriptor.manifest, 'manifest');
  const versioning = object(descriptor.bucketVersioning, 'bucketVersioning');
  const lock = object(object(descriptor.objectLock, 'objectLock').ObjectLockConfiguration, 'objectLock.ObjectLockConfiguration');

  // ── The pin ───────────────────────────────────────────────────────────────
  const uploaded = text(artefact, 'versionId');
  if (uploaded === '') fail('the artefact upload returned no VersionId: an unversioned bucket cannot be pinned, and an unpinned Code.S3Key is code that changes under a reviewed stack');
  if (text(manifest, 'agentObjectVersion') !== uploaded) {
    fail(`S3ObjectVersion mismatch: the template will be launched with AgentObjectVersion="${text(manifest, 'agentObjectVersion')}" but the upload returned "${uploaded}"`);
  }
  if (!HEX_64.test(text(artefact, 'sha256'))) fail('artefact.sha256 is not a 64-hex digest');
  if (text(manifest, 'agentSha256') !== text(artefact, 'sha256')) fail('the sha256 published with the release is not the digest of the object that was uploaded');
  if (!text(artefact, 'key').includes(`/${version}/`)) fail(`artefact.key "${text(artefact, 'key')}" does not sit under an immutable per-version path (.../${version}/...)`);

  // ── The template ──────────────────────────────────────────────────────────
  const templateDigest = createHash('sha256').update(templateText, 'utf8').digest('hex');
  if (text(template, 'sha256') !== templateDigest) fail(`the published template is not this repository's ${TEMPLATE_FILE}: expected sha256 ${templateDigest}, got "${text(template, 'sha256')}"`);
  const templateVersion = text(template, 'versionId');
  if (templateVersion === '') fail('the template upload returned no VersionId');
  if (text(manifest, 'templateVersionId') !== templateVersion) fail('the template version id in the manifest is not the one the upload returned');
  const url = text(template, 'url');
  if (!url.includes(`versionId=${templateVersion}`)) fail(`the template URL does not pin its own version: a quick-create link built from "${url}" would fetch whatever is at that key today`);
  if (!url.includes(`/${version}/`)) fail(`the template URL "${url}" is not an immutable per-version path`);

  // ── The bucket ────────────────────────────────────────────────────────────
  if (text(versioning, 'Status') !== 'Enabled') fail(`bucket versioning is "${text(versioning, 'Status')}", not Enabled: without it there are no version ids to pin`);
  if (text(versioning, 'MFADelete') !== 'Enabled') fail('MFA delete is not enabled: a stolen pipeline credential could delete the published version and replace it');
  if (text(lock, 'ObjectLockEnabled') !== 'Enabled') fail('Object Lock is not enabled on the bucket: published bytes must be immutable, because CloudFormation checks no signature and no digest when it fetches them');
  const retention = object(object(lock.Rule ?? {}, 'objectLock rule').DefaultRetention ?? {}, 'objectLock default retention');
  if (text(retention, 'Mode') !== 'COMPLIANCE') {
    fail(`Object Lock default retention is "${text(retention, 'Mode')}", not COMPLIANCE: GOVERNANCE mode is bypassable by any principal holding s3:BypassGovernanceRetention, including a compromised release pipeline`);
  }

  // ── The template's own wiring, as it is in this repository ────────────────
  if (!/S3ObjectVersion:\s*\n\s*Ref:\s*AgentObjectVersion/.test(templateText)) fail(`${TEMPLATE_FILE} no longer pins Code.S3ObjectVersion to the AgentObjectVersion parameter`);
  const parameter = /\n {2}AgentObjectVersion:\n((?: {4}.*\n|\n)*)/.exec(templateText);
  if (parameter === null) fail(`${TEMPLATE_FILE} declares no AgentObjectVersion parameter`);
  else if (/^\s*Default:/m.test(parameter[1])) fail(`${TEMPLATE_FILE} gives AgentObjectVersion a default: an unpinned launch must be impossible, not merely discouraged`);

  return failures;
};

const main = () => {
  const source = process.argv[2];
  if (source === undefined) throw new Error('usage: verify-publication.mjs <descriptor.json | ->');
  const descriptor = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8'));
  const templateText = readFileSync(join(moduleDir, TEMPLATE_FILE), 'utf8');

  const failures = verifyPublication(object(descriptor, 'descriptor'), templateText);
  for (const failure of failures) process.stderr.write(`[FAIL] ${failure}\n`);
  if (failures.length === 0) {
    console.log('[ok] the publication is pinned, versioned and locked');
    return;
  }
  process.stderr.write(`[FAIL] ${String(failures.length)} publication requirement(s) unmet — see PUBLISHING.md\n`);
  process.exitCode = 1;
};

try {
  main();
} catch (error) {
  process.stderr.write(`[FAIL] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
