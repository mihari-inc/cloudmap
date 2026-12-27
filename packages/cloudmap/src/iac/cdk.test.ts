// SPDX-License-Identifier: MIT
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { validateSnapshot } from '../model/snapshot.js';
import { REDACTED_MARKER } from '../scrub/index.js';
import { importCdk, readCdkAssembly } from './cdk.js';
import { GOLDEN_TAKEN_AT, byAddress, fixturePath, readGolden } from './testing.js';

const PLANTED = Object.freeze(['AKIAIOSFODNN7EXAMPLE', 'BEGIN RSA PRIVATE KEY', 'cm-planted', 'hunter2', 'IyEvYmluL2Jhc2g']);

const imported = async (name: string) => await importCdk(fixturePath(`cdk/${name}`), { takenAt: GOLDEN_TAKEN_AT });

describe('a CDK cloud assembly', () => {
  it('reads every CloudFormation stack artifact of the manifest', () => {
    const assembly = readCdkAssembly(fixturePath('cdk/app'));
    expect(assembly.stacks.map((stack) => stack.id)).toEqual(['CmNetworkStack', 'CmAppStack']);
    expect(assembly.stacks[0]?.environment).toMatchObject({ account: '000000000000', region: 'eu-west-1' });
  });

  it('imports into a snapshot the engine validates', async () => {
    const { snapshot } = await imported('app');
    expect(() => validateSnapshot(snapshot)).not.toThrow();
    expect(snapshot.kind).toBe('declared');
    expect(snapshot.resources.every((row) => row.provenance.source === 'cloudformation')).toBe(true);
  });

  it('takes account and region from the artifact environment', async () => {
    const { snapshot } = await imported('app');
    expect(snapshot.resources.every((row) => row.scope.account === '000000000000')).toBe(true);
    expect(snapshot.scopes).toEqual([{ provider: 'aws', externalId: '000000000000' }]);
  });

  it('keeps the two stacks apart by prefixing the logical id', async () => {
    const { snapshot } = await imported('app');
    const rows = byAddress(snapshot);
    expect(rows.get('CmNetworkStack.Vpc8378EB38')?.kind).toBe('network');
    expect(rows.get('CmAppStack.AppQueue3F0E2C0D')?.kind).toBe('queue');
    expect(rows.get('CmNetworkStack.VpcPublicSubnet1Subnet5C2D37C4')?.parentId).toBe(rows.get('CmNetworkStack.Vpc8378EB38')?.id);
  });

  it('draws the intra-stack wiring of the templates', async () => {
    const { snapshot } = await imported('app');
    const rows = byAddress(snapshot);
    const fn = rows.get('CmAppStack.AppFunctionF1E2D3C4');
    expect(snapshot.relationships.some((rel) => rel.type === 'attached_to' && rel.from === fn?.id && rel.to === rows.get('CmAppStack.AppFunctionRole9A8B7C6D')?.id)).toBe(true);
    expect(snapshot.relationships.some((rel) => rel.type === 'depends_on' && rel.from === fn?.id && rel.to === rows.get('CmAppStack.AppQueue3F0E2C0D')?.id)).toBe(true);
  });

  it('reproduces its golden byte for byte', async () => {
    const { snapshot } = await imported('app');
    const actual = JSON.parse(JSON.stringify({ snapshot })) as unknown;
    expect(actual).toEqual(readGolden('cdk/app.cdk.golden.json', actual));
  });

  it('applies the scrub rules the tfstate importer applies', async () => {
    const result = await imported('planted');
    for (const marker of PLANTED) expect(JSON.stringify(result)).not.toContain(marker);

    const box = byAddress(result.snapshot).get('CmPlantedStack.SecretBox');
    const raw = box?.raw as Record<string, unknown>;
    expect(raw['user_data']).toBeUndefined();
    expect(raw['subnet_id']).toBe('subnet-0aa11bb22cc33dd44');
    expect(box?.tags['access_key']).toBe(REDACTED_MARKER);
    expect(box?.tags['Name']).toBe('secret-box');
    expect(new Set(result.redactions.map((r) => r.reason)).has('not_allowlisted')).toBe(true);
  });

  it('reads an assembly a current CDK writes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cloudmap-cdk-'));
    try {
      cpSync(fixturePath('cdk/app'), directory, { recursive: true });
      const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as Record<string, unknown>;
      writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ ...manifest, version: '56.0.0' }));
      expect(readCdkAssembly(directory)).toMatchObject({ version: '56.0.0', stacks: readCdkAssembly(fixturePath('cdk/app')).stacks });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses a directory that is not a cloud assembly', async () => {
    await expect(importCdk(fixturePath('tfstate'))).rejects.toThrow(/manifest\.json/);
  });
});
