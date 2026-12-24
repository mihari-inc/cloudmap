// SPDX-License-Identifier: MIT
import { buildResourceIndex, linkEntity } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { PROVIDER_ID, SOURCE } from './cai-types.js';
import { localNameOf, normalizeAssets, regionOf, stateOf, zoneOf } from './normalize.js';
import { BUCKET_PROD, INSTANCE_PROD, NESTED_ASSETS } from './__fixtures__/cai.js';

const OBSERVED_AT = '2026-09-08T00:00:00.000Z';

const rowsOf = async () => await normalizeAssets(NESTED_ASSETS, { observedAt: OBSERVED_AT });
const find = (rows: Awaited<ReturnType<typeof rowsOf>>, nativeId: string) => rows.find((row) => row.nativeId === nativeId);

describe('placement helpers', () => {
  it('splits a zone into its region, and leaves a region alone', () => {
    expect(zoneOf('europe-west1-b')).toBe('europe-west1-b');
    expect(regionOf('europe-west1-b')).toBe('europe-west1');
    expect(zoneOf('europe-west1')).toBeUndefined();
    expect(regionOf('europe-west1')).toBe('europe-west1');
    expect(regionOf(undefined)).toBeUndefined();
  });

  it('keeps a multi-region location as it is, rather than inventing a zone', () => {
    expect(regionOf('eu')).toBe('eu');
    expect(zoneOf('eu')).toBeUndefined();
  });

  it('maps CAI state words onto the engine vocabulary', () => {
    expect(stateOf('RUNNING')).toBe('running');
    expect(stateOf('RUNNABLE')).toBe('running');
    expect(stateOf('TERMINATED')).toBe('terminated');
    expect(stateOf('PROVISIONING')).toBe('creating');
    expect(stateOf(undefined)).toBe('unknown');
    expect(stateOf('SOMETHING_NEW')).toBe('unknown');
  });

  it('takes the provider-local name out of a full resource name', () => {
    expect(localNameOf(INSTANCE_PROD.name)).toBe('projects/lantern-prod-01/zones/europe-west1-b/instances/api-01');
    expect(localNameOf(BUCKET_PROD.name)).toBe('lantern-prod-artifacts');
  });
});

describe('normalizeAssets', () => {
  it('resolves the registry row of a known asset type', async () => {
    const instance = find(await rowsOf(), INSTANCE_PROD.name);
    expect(instance?.provider).toBe(PROVIDER_ID);
    expect(instance?.type).toBe('compute.googleapis.com/Instance');
    expect(instance?.kind).toBe('instance');
    expect(instance?.category).toBe('compute');
    expect(instance?.service).toBe('compute');
    expect(instance?.name).toBe('api-01');
  });

  it('scopes a row on its project, its region and its zone', async () => {
    const instance = find(await rowsOf(), INSTANCE_PROD.name);
    expect(instance?.scope).toEqual({ provider: 'gcp', account: 'lantern-prod-01', region: 'europe-west1', zone: 'europe-west1-b' });
    expect(instance?.urn).toBe('cm:gcp:lantern-prod-01:europe-west1-b:compute.googleapis.com/Instance:projects/lantern-prod-01/zones/europe-west1-b/instances/api-01');
  });

  it('carries labels as tags, the raw state and the CAI provenance', async () => {
    const instance = find(await rowsOf(), INSTANCE_PROD.name);
    expect(instance?.tags).toEqual({ env: 'prod', team: 'platform' });
    expect(instance?.state).toBe('running');
    expect(instance?.stateRaw).toBe('RUNNING');
    expect(instance?.provenance).toEqual({ source: SOURCE, observedAt: OBSERVED_AT });
    expect(instance?.createdAt).toBe('2026-03-04T09:12:44.000Z');
    expect(instance?.id).toHaveLength(26);
    expect(instance?.rawHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('carries the id an instance reports of itself, so its telemetry links to it', async () => {
    const rows = await normalizeAssets([{ ...INSTANCE_PROD, instanceId: '4567890123456789012' }], { observedAt: OBSERVED_AT });
    const instance = find(rows, INSTANCE_PROD.name);

    expect(instance?.akas).toContain('4567890123456789012');
    // What a collector on the machine sends: the `host.id` its metadata server gives it.
    const host = { type: 'host' as const, identifying: { 'host.id': '4567890123456789012' } };
    expect(linkEntity(host, buildResourceIndex(rows))).toEqual([{ resourceId: instance?.id, confidence: 'authoritative', rule: 'host.id' }]);
  });

  it('synthesises the organization, both folder levels and both projects', async () => {
    const rows = await rowsOf();
    const scopes = rows.filter((row) => ['organization', 'folder', 'account'].includes(row.kind));
    expect(scopes.map((row) => `${row.kind}:${row.name}`)).toEqual([
      'organization:700100200300',
      'folder:412299887766',
      'folder:5566778899',
      'folder:9911223344',
      'account:lantern-prod-01',
      'account:lantern-stage-02',
    ]);
  });

  it('links every row to its CAI parent, three ancestry levels deep', async () => {
    const rows = await rowsOf();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const chain: string[] = [];
    let cursor = find(rows, INSTANCE_PROD.name);
    while (cursor !== undefined) {
      chain.push(`${cursor.kind}:${cursor.name}`);
      cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
    }
    expect(chain).toEqual([
      'instance:api-01',
      'account:lantern-prod-01',
      'folder:5566778899',
      'folder:412299887766',
      'organization:700100200300',
    ]);
  });

  it('roots the organization and nothing else', async () => {
    const rows = await rowsOf();
    expect(rows.filter((row) => row.parentId === null).map((row) => row.kind)).toEqual(['organization']);
  });
});
