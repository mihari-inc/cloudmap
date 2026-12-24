// SPDX-License-Identifier: MIT
import { buildResourceIndex, linkEntity } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { SEARCH_PAGE_SIZE, SEARCH_READ_MASK } from './cai-types.js';
import type { Asset, ResourceSearchResult } from './cai-types.js';
import { assetOfAsset, assetOfSearchResult, discover } from './discovery.js';
import type { CaiSource, SearchRequest } from './discovery.js';
import { normalizeAssets } from './normalize.js';
import { LIST_ASSETS_PAGE, ORG_ID, SEARCH_PAGE_1, SEARCH_PAGE_2 } from './__fixtures__/cai.js';

/** A source replaying recorded pages. It never opens a socket; there is no client here to open one. */
const recordingSource = (): { readonly source: CaiSource; readonly requests: SearchRequest[] } => {
  const requests: SearchRequest[] = [];
  const source: CaiSource = {
    async *searchAllResources(request) {
      requests.push(request);
      for (const row of [...SEARCH_PAGE_1, ...SEARCH_PAGE_2]) yield row;
    },
    async *listAssets() {
      for (const row of LIST_ASSETS_PAGE) yield row;
    },
  };
  return { source, requests };
};

describe('assetOfSearchResult', () => {
  it('rebuilds one ancestry chain from project / folders / organization', () => {
    const row = SEARCH_PAGE_1[1] as ResourceSearchResult;
    expect(assetOfSearchResult(row).ancestors).toEqual([
      'projects/lantern-prod-01',
      'folders/5566778899',
      'folders/412299887766',
      `organizations/${ORG_ID}`,
    ]);
  });

  it('keeps the placement and naming fields and drops nothing else silently', () => {
    const asset = assetOfSearchResult(SEARCH_PAGE_1[1] as ResourceSearchResult);
    expect(asset.location).toBe('europe-west1-b');
    expect(asset.labels).toEqual({ env: 'prod', team: 'platform' });
    expect(asset.state).toBe('RUNNING');
  });
});

describe('assetOfAsset', () => {
  it('takes the ancestry CAI computed, verbatim', () => {
    const asset = assetOfAsset(LIST_ASSETS_PAGE[0] as Asset);
    expect(asset.ancestors[0]).toBe('projects/lantern-prod-01');
    expect(asset.ancestors.at(-1)).toBe(`organizations/${ORG_ID}`);
    expect(asset.location).toBe('europe-west1');
  });
});

describe('the id a Compute Engine instance reports of itself', () => {
  const INSTANCE = '//compute.googleapis.com/projects/lantern-prod-01/zones/europe-west1-b/instances/api-01';
  const listed = (id: unknown, assetType = 'compute.googleapis.com/Instance'): Asset => ({ name: INSTANCE, assetType, resource: { data: { id } } });

  it('is read off the `listAssets` row of an instance', () => {
    expect(assetOfAsset(listed('4567890123456789012')).instanceId).toBe('4567890123456789012');
  });

  it('is not read off a number, which cannot hold a 64-bit id, nor off another type', () => {
    expect(assetOfAsset(listed(4567890123456789012)).instanceId).toBeUndefined();
    expect(assetOfAsset(listed('4567890123456789012', 'compute.googleapis.com/Disk')).instanceId).toBeUndefined();
  });

  it('survives the merge with the search row of the same instance, which has none', async () => {
    const source: CaiSource = {
      async *searchAllResources() {
        yield { name: INSTANCE, assetType: 'compute.googleapis.com/Instance', state: 'RUNNING' };
      },
      async *listAssets() {
        yield listed('4567890123456789012');
      },
    };

    const { assets } = await discover(source, { scope: `organizations/${ORG_ID}` });

    expect(assets).toHaveLength(1);
    expect(assets[0]?.instanceId).toBe('4567890123456789012');
    expect(assets[0]?.state).toBe('RUNNING');
  });
});

describe('discover', () => {
  it('asks for pages of 500 under the enumerated read mask', async () => {
    const { source, requests } = recordingSource();
    await discover(source, { scope: `organizations/${ORG_ID}` });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.pageSize).toBe(SEARCH_PAGE_SIZE);
    expect(requests[0]?.readMask).toEqual({ paths: [...SEARCH_READ_MASK] });
    expect(requests[0]?.scope).toBe(`organizations/${ORG_ID}`);
  });

  it('merges both reads into one asset per full resource name', async () => {
    const { source } = recordingSource();
    const result = await discover(source, { scope: `organizations/${ORG_ID}` });
    const names = result.assets.map((asset) => asset.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('//compute.googleapis.com/projects/lantern-prod-01/zones/europe-west1-b/instances/api-01');
    expect(names).toContain('//storage.googleapis.com/lantern-prod-artifacts');
  });

  it('links the telemetry of an instance to it, by the id the recorded `listAssets` row states', async () => {
    const recorded = LIST_ASSETS_PAGE.find((row) => row.assetType === 'compute.googleapis.com/Instance');
    const { source } = recordingSource();
    const result = await discover(source, { scope: `organizations/${ORG_ID}` });
    const rows = await normalizeAssets(result.assets);
    const instance = rows.find((row) => row.nativeId === recorded?.name);

    const host = { type: 'host' as const, identifying: { 'host.id': String(recorded?.resource?.data?.['id']) } };
    expect(linkEntity(host, buildResourceIndex(rows))).toEqual([{ resourceId: instance?.id, confidence: 'authoritative', rule: 'host.id' }]);
  });

  it('reports one ok coverage row per service actually read', async () => {
    const { source } = recordingSource();
    const result = await discover(source, { scope: `organizations/${ORG_ID}` });
    expect(result.coverage.map((row) => `${row.service}:${row.status}:${String(row.rows)}`)).toEqual([
      'compute:ok:2',
      'container:ok:1',
      'run:ok:1',
      'storage:ok:1',
    ]);
  });

  it('degrades to a denied coverage row instead of throwing when CAI refuses', async () => {
    const denied: CaiSource = {
      // eslint-disable-next-line require-yield
      async *searchAllResources() {
        throw Object.assign(new Error('Request had insufficient authentication scopes.'), { code: 7 });
      },
      async *listAssets() {
        for (const row of LIST_ASSETS_PAGE) yield row;
      },
    };
    const result = await discover(denied, { scope: `organizations/${ORG_ID}` });
    expect(result.coverage.some((row) => row.status === 'denied')).toBe(true);
    expect(result.assets.length).toBeGreaterThan(0);
  });
});
