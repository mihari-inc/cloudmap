// SPDX-License-Identifier: MIT

/**
 * THE RELEASE ARTEFACT: the Lambda zip, its checksum, and the publication that
 * is not allowed to happen yet (P5-PKG-2).
 *
 * WHY THESE TESTS LIVE BESIDE `deploy.test.ts`. Same reason: `deploy/` ships
 * inside this package's tarball, so the scripts that package and publish it are
 * this package's surface.
 *
 * THE THREE PROPERTIES THEY PIN.
 *
 * 1. THE ZIP IS THE SAME BYTES TWICE. A checksum printed in release notes is
 *    worth nothing if packing the same tree twice produces two digests, so the
 *    packer sorts its entries, flattens timestamps to the DOS epoch and
 *    normalises permissions. Anyone can rebuild and compare.
 *
 * 2. THE CHECKSUM IS PUBLISHED IN THE FORM PEOPLE ALREADY VERIFY WITH. One
 *    `sha256sum -c` line, not prose.
 *
 * 3. THE BUCKET PUBLICATION IS GUARDED BEFORE IT EXISTS. CloudFormation
 *    verifies NEITHER a cosign signature NOR a checksum when it fetches
 *    `Code.S3Bucket` / `Code.S3Key`: it reads whatever bytes S3 hands back. The
 *    only integrity control on that path is immutability — a versioned bucket
 *    with Object Lock in compliance mode, a template pinned to one
 *    `S3ObjectVersion`, and a template URL that embeds its own version. The
 *    guard that asserts all of it is written and tested NOW, while the account
 *    it would run against does not exist yet.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tempDir } from '../testing.js';

/** Repository root of the engine monorepo, four levels above this file. */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const packScript = join(repoRoot, 'deploy', 'aws-lambda', 'pack-artefact.mjs');
const verifyScript = join(repoRoot, 'deploy', 'aws-cloudformation', 'verify-publication.mjs');
const templatePath = join(repoRoot, 'deploy', 'aws-cloudformation', 'quick-create.yaml');
const releaseWorkflow = join(repoRoot, '.github', 'workflows', 'release.yml');

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const unzipOnPath = (): boolean => spawnSync('unzip', ['-v'], { encoding: 'utf8' }).status === 0;

let temp: Awaited<ReturnType<typeof tempDir>>;

/**
 * A staged bundle: what `build-bundle.mjs` leaves behind, minus the npm install.
 * The packer is given a staged tree rather than building one, so no test here
 * ever reaches the network.
 */
const stage = (path: string): string => {
  mkdirSync(join(path, 'node_modules', '@mihari', 'cloudmap-cli', 'bin'), { recursive: true });
  mkdirSync(join(path, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(path, 'index.mjs'), 'export const handler = async () => ({ ok: true });\n');
  writeFileSync(join(path, 'package.json'), '{ "name": "cloudmap-agent-bundle", "type": "module" }\n');
  writeFileSync(join(path, 'node_modules', '@mihari', 'cloudmap-cli', 'bin', 'cloudmap.mjs'), '#!/usr/bin/env node\n');
  chmodSync(join(path, 'node_modules', '@mihari', 'cloudmap-cli', 'bin', 'cloudmap.mjs'), 0o755);
  // npm links every package bin here; a symlink inside a zip is a portability
  // trap and a Lambda never runs a package bin.
  symlinkSync('../@mihari/cloudmap-cli/bin/cloudmap.mjs', join(path, 'node_modules', '.bin', 'cloudmap'));
  return path;
};

const pack = (out: string, stageDir: string, version = '0.1.0') =>
  spawnSync(process.execPath, [packScript, '--stage', stageDir, '--version', version, '--out', out], { encoding: 'utf8' });

beforeAll(async () => {
  temp = await tempDir();
});
afterAll(async () => {
  await temp.cleanup();
});

describe('the release artefact is packed reproducibly', () => {
  it('writes the zip, a sha256sum line and a manifest, all named for the version', () => {
    const out = join(temp.path, 'out-1');
    const result = pack(out, stage(join(temp.path, 'stage-1')));

    expect(result.stderr).not.toContain('Error');
    expect(result.status).toBe(0);
    expect(readdirSync(out).sort()).toEqual([
      'cloudmap-agent-0.1.0.manifest.json',
      'cloudmap-agent-0.1.0.zip',
      'cloudmap-agent-0.1.0.zip.sha256',
    ]);
  });

  it('records the digest of the bytes it actually wrote, in the format sha256sum -c reads', () => {
    const out = join(temp.path, 'out-2');
    pack(out, stage(join(temp.path, 'stage-2')));

    const digest = sha256(readFileSync(join(out, 'cloudmap-agent-0.1.0.zip')));
    const manifest = JSON.parse(readFileSync(join(out, 'cloudmap-agent-0.1.0.manifest.json'), 'utf8'));

    expect(manifest.sha256).toBe(digest);
    expect(manifest.version).toBe('0.1.0');
    // `<64 hex><two spaces><name>`: the exact line `sha256sum -c` expects.
    expect(readFileSync(join(out, 'cloudmap-agent-0.1.0.zip.sha256'), 'utf8')).toBe(`${digest}  cloudmap-agent-0.1.0.zip\n`);
  });

  it('packs the same tree to the same bytes twice', () => {
    // WHY: a digest in release notes is a claim anyone may re-derive. Entries
    // sorted, timestamps flattened, permissions normalised — or the claim is
    // "trust the file we uploaded", which is not verification.
    const first = join(temp.path, 'out-3');
    const second = join(temp.path, 'out-4');
    pack(first, stage(join(temp.path, 'stage-3')));
    pack(second, stage(join(temp.path, 'stage-4')));

    expect(sha256(readFileSync(join(first, 'cloudmap-agent-0.1.0.zip')))).toBe(sha256(readFileSync(join(second, 'cloudmap-agent-0.1.0.zip'))));
  });

  it('leaves the handler at the archive root and drops symlinked bins', () => {
    const out = join(temp.path, 'out-5');
    pack(out, stage(join(temp.path, 'stage-5')));
    const manifest = JSON.parse(readFileSync(join(out, 'cloudmap-agent-0.1.0.manifest.json'), 'utf8'));

    // Lambda resolves `index.handler` from the archive root.
    expect(manifest.entries).toContain('index.mjs');
    expect(manifest.entries).toContain('node_modules/@mihari/cloudmap-cli/bin/cloudmap.mjs');
    expect(manifest.entries.filter((name: string) => name.includes('node_modules/.bin/'))).toEqual([]);
  });

  it('refuses a stage with no handler in it', () => {
    const empty = join(temp.path, 'stage-empty');
    mkdirSync(empty, { recursive: true });
    const result = pack(join(temp.path, 'out-6'), empty);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('index.mjs');
  });

  it('builds through the module\'s own builder, with the versions variables.tf pins', () => {
    // WHY: no second definition of what the bundle is. The packer hands
    // `build-bundle.mjs` the same query Terraform's `data "external"` hands it,
    // with `aws_package_version` / `sdk_package_version` read from variables.tf
    // — so the released zip and a default `terraform apply` install the same
    // packages. Pointed at a tarball that is not there, the builder is the one
    // that says so, which is the proof the call reached it.
    const result = spawnSync(process.execPath, [packScript, '--tarball', join(temp.path, 'absent.tgz'), '--version', '0.1.0', '--out', join(temp.path, 'out-8')], { encoding: 'utf8' });

    expect(result.stderr).toContain('does not exist');
    expect(result.status).not.toBe(0);
  });

  it.runIf(unzipOnPath())('produces an archive a stock unzip accepts', () => {
    const out = join(temp.path, 'out-7');
    pack(out, stage(join(temp.path, 'stage-7')));
    const test = spawnSync('unzip', ['-t', join(out, 'cloudmap-agent-0.1.0.zip')], { encoding: 'utf8' });

    expect(test.stdout).toContain('No errors detected');
    expect(test.status).toBe(0);
  });
});

/**
 * The publication descriptor: what an `aws s3api put-object` round actually
 * returned, handed to the guard as JSON. No test and no CI job here ever calls
 * AWS — the guard is a pure function over the answers, which is also what makes
 * it runnable the day the account exists.
 */
const publication = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: '0.1.0',
  region: 'eu-west-1',
  bucket: 'mihari-cloudmap-eu-west-1',
  artefact: { key: 'agent/0.1.0/cloudmap-agent.zip', versionId: 'Kd3fAkeVersionId', sha256: 'a'.repeat(64) },
  template: {
    key: 'stack/0.1.0/quick-create.yaml',
    versionId: 'Tm9fAkeTemplateId',
    sha256: sha256(readFileSync(templatePath)),
    url: 'https://mihari-cloudmap-eu-west-1.s3.eu-west-1.amazonaws.com/stack/0.1.0/quick-create.yaml?versionId=Tm9fAkeTemplateId',
  },
  // What the Install page will hand the console as `param_AgentObjectVersion`.
  manifest: { agentObjectVersion: 'Kd3fAkeVersionId', agentSha256: 'a'.repeat(64), templateVersionId: 'Tm9fAkeTemplateId' },
  bucketVersioning: { Status: 'Enabled', MFADelete: 'Enabled' },
  objectLock: { ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Years: 10 } } } },
  ...over,
});

const verify = (descriptor: Record<string, unknown>) =>
  spawnSync(process.execPath, [verifyScript, '-'], { input: JSON.stringify(descriptor), encoding: 'utf8' });

describe('the publication guard', () => {
  it('accepts a publication that is pinned, locked and versioned', () => {
    const result = verify(publication());

    expect(`${result.stdout}${result.stderr}`).not.toContain('[FAIL]');
    expect(result.status).toBe(0);
  });

  it('rejects a pin that is not the version id the upload returned', () => {
    // WHY THIS IS THE CENTRAL ASSERTION. CloudFormation checks no signature and
    // no digest when it fetches the code object. If the template is pinned to a
    // version id that is not the one we just uploaded, the stack deploys bytes
    // nobody reviewed — and the failure is silent.
    const result = verify(publication({ manifest: { agentObjectVersion: 'SomeOtherVersion', agentSha256: 'a'.repeat(64), templateVersionId: 'Tm9fAkeTemplateId' } }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('S3ObjectVersion');
  });

  it('rejects a bucket without Object Lock in compliance mode', () => {
    const governance = { ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Years: 10 } } } };

    expect(verify(publication({ objectLock: { ObjectLockConfiguration: {} } })).status).not.toBe(0);
    // GOVERNANCE is bypassable by anyone holding s3:BypassGovernanceRetention.
    expect(verify(publication({ objectLock: governance })).stderr).toContain('COMPLIANCE');
  });

  it('rejects a bucket without versioning or without MFA delete', () => {
    expect(verify(publication({ bucketVersioning: { Status: 'Suspended', MFADelete: 'Enabled' } })).status).not.toBe(0);
    expect(verify(publication({ bucketVersioning: { Status: 'Enabled', MFADelete: 'Disabled' } })).stderr).toContain('MFA');
  });

  it('rejects a template URL that does not name its own version', () => {
    const url = 'https://mihari-cloudmap-eu-west-1.s3.eu-west-1.amazonaws.com/stack/quick-create.yaml';

    const result = verify(publication({ template: { ...(publication().template as object), url } }));

    expect(result.stderr).toContain('template URL');
    expect(result.status).not.toBe(0);
  });

  it('rejects published template bytes that differ from the template in this repository', () => {
    const template = { ...(publication().template as Record<string, unknown>), sha256: 'b'.repeat(64) };

    expect(verify(publication({ template })).stderr).toContain('quick-create.yaml');
  });

  it('reports every failure at once rather than the first', () => {
    const result = verify(publication({ bucketVersioning: { Status: 'Suspended', MFADelete: 'Disabled' }, objectLock: { ObjectLockConfiguration: {} } }));
    const failures = result.stderr.split('\n').filter((line) => line.includes('[FAIL]'));

    expect(failures.length).toBeGreaterThanOrEqual(3);
  });
});

describe('the release workflow', () => {
  const workflow = readFileSync(releaseWorkflow, 'utf8');

  it('builds the Lambda zip and uploads it with its checksum', () => {
    expect(workflow).toContain('deploy/aws-lambda/pack-artefact.mjs');
    expect(workflow).toMatch(/\.zip\.sha256/);
  });

  it('signs the artefact keyless, the way this repository already signs what it publishes', () => {
    // npm provenance is keyless Sigstore over the GitHub OIDC token; the zip is
    // signed the same way, so there is no long-lived key to leak or rotate.
    expect(workflow).toContain('sigstore/cosign-installer');
    expect(workflow).toContain('cosign sign-blob');
    expect(workflow).toContain('id-token: write');
    // `--key` on an `aws s3api` line is an object key; a cosign one would be a private key.
    expect(workflow).not.toMatch(/COSIGN_PRIVATE_KEY|cosign generate-key-pair|cosign sign-blob[^\n]*--key /);
  });

  it('publishes the digest where a reader of the release will find it', () => {
    expect(workflow).toMatch(/GITHUB_STEP_SUMMARY|gh release/);
  });

  it('carries the per-region publication as a job that skips with its reason', () => {
    // The job exists and is guarded, rather than being absent: the day the
    // account exists the change is a secret, not a rediscovery of what to assert.
    expect(workflow).toContain('verify-publication.mjs');
    expect(workflow).toContain('skipped — no Mihari-owned AWS account');
    expect(workflow).toMatch(/CLOUDMAP_ARTEFACT_ROLE_ARN/);
  });
});
