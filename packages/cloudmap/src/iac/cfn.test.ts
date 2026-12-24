// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { REDACTED_MARKER } from '../scrub/index.js';
import { validateSnapshot } from '../model/snapshot.js';
import { importCfn, parseCfnTemplate } from './cfn.js';
import { GOLDEN_TAKEN_AT, byAddress, loadFixtureText, readGolden } from './testing.js';

/** Markers planted in `fixtures/cfn/planted-secrets.cfn.yaml`; none may survive the import. */
const PLANTED = Object.freeze(['AKIAIOSFODNN7EXAMPLE', 'BEGIN RSA PRIVATE KEY', 'cm-planted', 'hunter2', 'IyEvYmluL2Jhc2g']);

const imported = async (name: string) => await importCfn(loadFixtureText(`cfn/${name}`), { takenAt: GOLDEN_TAKEN_AT });

describe('a CloudFormation / SAM template', () => {
  it('parses the short-form intrinsics a stock YAML parser rejects', () => {
    const template = parseCfnTemplate(loadFixtureText('cfn/aws-estate.cfn.yaml'));
    const resources = template['Resources'] as Record<string, { Properties: Record<string, unknown> }>;
    expect(resources['PublicSubnet']?.Properties['VpcId']).toEqual({ Ref: 'Vpc' });
    expect(resources['AppInstance']?.Properties['SecurityGroupIds']).toEqual([{ 'Fn::GetAtt': ['AppSecurityGroup', 'GroupId'] }]);
    expect(resources['AssetsBucket']?.Properties['BucketName']).toEqual({ 'Fn::Sub': 'cm-cfn-${Environment}-assets' });
  });

  it('imports into a snapshot the engine validates', async () => {
    const { snapshot } = await imported('aws-estate.cfn.yaml');
    expect(() => validateSnapshot(snapshot)).not.toThrow();
    expect(snapshot.kind).toBe('declared');
    expect(snapshot.resources.every((row) => row.provenance.source === 'cloudformation')).toBe(true);
  });

  it('resolves every AWS::* type, the SAM ones through the alias table', async () => {
    const { snapshot } = await imported('aws-estate.cfn.yaml');
    const byName = new Map(snapshot.resources.map((row) => [row.name, row]));
    expect(byName.get('Vpc')?.type).toBe('AWS::EC2::VPC');
    expect(byName.get('Vpc')?.kind).toBe('network');
    expect(byName.get('PublicSubnet')?.kind).toBe('subnet');
    expect(byName.get('ThumbnailFunction')?.type).toBe('AWS::Lambda::Function');
    expect(byName.get('PublicApi')?.type).toBe('AWS::ApiGateway::RestApi');
    expect(snapshot.resources.filter((row) => row.kind === 'unknown').map((row) => row.type)).toEqual([]);
  });

  it('turns Ref, GetAtt, Sub and DependsOn into placement and edges', async () => {
    const { snapshot } = await imported('aws-estate.cfn.yaml');
    const rows = byAddress(snapshot);
    const vpc = rows.get('Vpc');
    const subnet = rows.get('PublicSubnet');
    const instance = rows.get('AppInstance');
    const group = rows.get('AppSecurityGroup');
    expect(subnet?.parentId).toBe(vpc?.id);
    expect(instance?.parentId).toBe(subnet?.id);
    expect(snapshot.relationships.some((rel) => rel.type === 'secured_by' && rel.from === instance?.id && rel.to === group?.id)).toBe(true);
    expect(snapshot.relationships.some((rel) => rel.type === 'depends_on' && rel.from === instance?.id && rel.to === rows.get('PrivateSubnet')?.id)).toBe(true);
  });

  it('reproduces its golden byte for byte', async () => {
    const { snapshot } = await imported('aws-estate.cfn.yaml');
    const actual = JSON.parse(JSON.stringify({ snapshot })) as unknown;
    expect(actual).toEqual(readGolden('cfn/aws-estate.cfn.golden.json', actual));
  });

  it('applies the scrub rules the tfstate importer applies', async () => {
    const result = await imported('planted-secrets.cfn.yaml');
    expect(JSON.stringify(result)).not.toContain(PLANTED[0] as string);
    for (const marker of PLANTED) expect(JSON.stringify(result)).not.toContain(marker);

    const box = byAddress(result.snapshot).get('SecretBox');
    const raw = box?.raw as Record<string, unknown>;
    expect(raw['user_data']).toBeUndefined();
    expect(raw['subnet_id']).toBe('subnet-0aa11bb22cc33dd44');
    expect(box?.tags['access_key']).toBe(REDACTED_MARKER);
    expect(box?.tags['Name']).toBe('secret-box');

    const reasons = new Set(result.redactions.map((r) => r.reason));
    expect(reasons.has('not_allowlisted')).toBe(true);
  });

  it('refuses a document that is not a template', async () => {
    await expect(importCfn('just: a mapping')).rejects.toThrow(/Resources/);
  });
});
