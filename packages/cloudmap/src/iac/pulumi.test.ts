// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CloudmapError } from '../errors.js';
import { validateSnapshot } from '../model/snapshot.js';
import { REDACTED_MARKER } from '../scrub/index.js';
import { importPulumi } from './pulumi.js';
import { GOLDEN_TAKEN_AT, byAddress, loadFixtureJson, readGolden } from './testing.js';
import { E_PULUMI_PLAINTEXT_SECRETS } from './types.js';

const PLANTED = Object.freeze(['AKIAIOSFODNN7EXAMPLE', 'BEGIN RSA PRIVATE KEY', 'cm-planted', 'hunter2', 'IyEvYmluL2Jhc2g']);

const URN = 'urn:pulumi:prod::cm-estate::';

const imported = async (name: string) => await importPulumi(loadFixtureJson(`pulumi/${name}`), { takenAt: GOLDEN_TAKEN_AT });

describe('a Pulumi DeploymentV3 export', () => {
  it('imports into a snapshot the engine validates', async () => {
    const { snapshot } = await imported('aws-estate.pulumi.json');
    expect(() => validateSnapshot(snapshot)).not.toThrow();
    expect(snapshot.kind).toBe('declared');
    expect(snapshot.resources.every((row) => row.provenance.source === 'pulumi')).toBe(true);
  });

  it('resolves the Pulumi tokens through the alias table and drops the engine rows', async () => {
    const { snapshot } = await imported('aws-estate.pulumi.json');
    const byName = new Map(snapshot.resources.map((row) => [row.name, row]));
    expect(byName.get('main')?.type).toBe('AWS::EC2::VPC');
    expect(byName.get('assets')?.type).toBe('AWS::S3::Bucket');
    expect(snapshot.resources.filter((row) => row.kind === 'unknown').map((row) => row.type)).toEqual([]);
    expect(snapshot.resources.some((row) => row.type.startsWith('pulumi:'))).toBe(false);
  });

  it('reads the real identifiers, so a row merges with a live one', async () => {
    const { snapshot } = await imported('aws-estate.pulumi.json');
    const vpc = byAddress(snapshot).get(`${URN}aws:ec2/vpc:Vpc::main`);
    expect(vpc?.nativeId).toBe('arn:aws:ec2:eu-west-1:000000000000:vpc/vpc-0a1b2c3d4e5f60718');
    expect(vpc?.scope).toMatchObject({ account: '000000000000', region: 'eu-west-1' });
  });

  it('turns propertyDependencies into placement and typed edges', async () => {
    const { snapshot } = await imported('aws-estate.pulumi.json');
    const rows = byAddress(snapshot);
    const subnet = rows.get(`${URN}aws:ec2/subnet:Subnet::public`);
    const instance = rows.get(`${URN}aws:ec2/instance:Instance::app`);
    const group = rows.get(`${URN}aws:ec2/securityGroup:SecurityGroup::app`);
    expect(subnet?.parentId).toBe(rows.get(`${URN}aws:ec2/vpc:Vpc::main`)?.id);
    expect(instance?.parentId).toBe(subnet?.id);
    expect(snapshot.relationships.some((rel) => rel.type === 'secured_by' && rel.from === instance?.id && rel.to === group?.id)).toBe(true);
  });

  it('reproduces its golden byte for byte', async () => {
    const { snapshot } = await imported('aws-estate.pulumi.json');
    const actual = JSON.parse(JSON.stringify({ snapshot })) as unknown;
    expect(actual).toEqual(readGolden('pulumi/aws-estate.pulumi.golden.json', actual));
  });

  it('strips a declared secret output instead of carrying its ciphertext', async () => {
    const { snapshot, redactions } = await imported('aws-estate.pulumi.json');
    const db = byAddress(snapshot).get(`${URN}aws:rds/instance:Instance::app`);
    expect((db?.raw as Record<string, unknown>)['password']).toBeUndefined();
    expect(redactions.some((r) => r.reason === 'sensitive_path' && r.path === 'password')).toBe(true);
  });

  it('applies the scrub rules the tfstate importer applies', async () => {
    const result = await imported('planted-secrets.pulumi.json');
    for (const marker of PLANTED) expect(JSON.stringify(result)).not.toContain(marker);

    const box = byAddress(result.snapshot).get(`${URN}aws:ec2/instance:Instance::secret_box`);
    const raw = box?.raw as Record<string, unknown>;
    expect(raw['user_data']).toBeUndefined();
    expect(raw['private_key']).toBeUndefined();
    expect(raw['subnet_id']).toBe('subnet-0aa11bb22cc33dd44');
    expect(box?.tags['access_key']).toBe(REDACTED_MARKER);
    expect(box?.tags['Name']).toBe('secret-box');

    const db = byAddress(result.snapshot).get(`${URN}aws:rds/instance:Instance::leaky_endpoint`);
    expect(db?.network?.dnsNames).toEqual([REDACTED_MARKER]);
    expect(db?.stateRaw).toBe(REDACTED_MARKER);
  });
});

describe('a Pulumi export produced with --show-secrets', () => {
  it('is refused outright, naming the flag', async () => {
    const error = await importPulumi(loadFixtureJson('pulumi/plaintext-secrets.pulumi.json')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CloudmapError);
    expect((error as CloudmapError).code).toBe(E_PULUMI_PLAINTEXT_SECRETS);
    expect((error as Error).message).toContain('--show-secrets');
  });

  it('refuses an output the export declares secret but writes in the clear', async () => {
    const error = await importPulumi(loadFixtureJson('pulumi/bare-secret-output.pulumi.json')).catch((e: unknown) => e);
    expect((error as CloudmapError).code).toBe(E_PULUMI_PLAINTEXT_SECRETS);
    expect((error as Error).message).toContain('secretString');
  });

  it('never repeats the secret it refused', async () => {
    const error = await importPulumi(loadFixtureJson('pulumi/plaintext-secrets.pulumi.json')).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain('hunter2');
  });
});
