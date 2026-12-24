// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { LIST_CONTENT_TYPE, SEARCH_PAGE_SIZE, SEARCH_READ_MASK } from './cai-types.js';
import type { Asset } from './cai-types.js';
import { assetOfAsset } from './discovery.js';
import { E_SDK_MISSING, caiSourceOf, liveListRequest, liveSearchRequest } from './source.js';

const sourceText = readFileSync(new URL('./source.ts', import.meta.url), 'utf8');

describe('the live CAI adapter', () => {
  it('never imports the Google SDK statically, so the package installs and runs without it', () => {
    expect(sourceText).not.toMatch(/^import .*@google-cloud/m);
    expect(sourceText).toContain('/* @vite-ignore */');
  });

  it('is the only module in the package that mentions the SDK at all', () => {
    for (const file of ['discovery.ts', 'normalize.ts', 'snapshot.ts', 'ancestors.ts', 'index.ts']) {
      expect(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')).not.toContain('@google-cloud');
    }
  });

  it('accepts no credential: authentication is Application Default Credentials only', () => {
    expect(sourceText).not.toMatch(/keyFile|credentials\s*:|GOOGLE_APPLICATION_CREDENTIALS/);
  });

  it('sends pages of 500 under the enumerated read mask', () => {
    expect(liveSearchRequest('organizations/700100200300')).toEqual({
      scope: 'organizations/700100200300',
      pageSize: SEARCH_PAGE_SIZE,
      readMask: { paths: SEARCH_READ_MASK },
    });
    expect(liveSearchRequest('organizations/1').readMask.paths).not.toContain('*');
  });

  it('asks listAssets for RESOURCE content, never RESOURCE_DATA or IAM_POLICY', () => {
    expect(liveListRequest('organizations/1')).toEqual({
      parent: 'organizations/1',
      contentType: 'RESOURCE',
      pageSize: SEARCH_PAGE_SIZE,
    });
    expect(LIST_CONTENT_TYPE).toBe('RESOURCE');
  });

  it('names its own error code for a missing SDK', () => {
    expect(E_SDK_MISSING).toBe('E_GCP_SDK_MISSING');
  });
});

describe('a `listAssets` row, as the SDK decodes it', () => {
  const INSTANCE = '//compute.googleapis.com/projects/lantern-prod-01/zones/europe-west1-b/instances/api-01';

  /** The rows the adapter hands over for the rows a client yields. */
  const listed = async (...rows: readonly unknown[]): Promise<Asset[]> => {
    const client = {
      async *searchAllResourcesAsync() {},
      async *listAssetsAsync() {
        yield* rows as Asset[];
      },
    };
    const out: Asset[] = [];
    for await (const row of caiSourceOf(client).listAssets(liveListRequest('organizations/1'))) out.push(row);
    return out;
  };

  // `resource.data` is a protobuf `Struct` over gRPC: every value sits under the name of its kind.
  const struct = {
    fields: {
      id: { stringValue: '4567890123456789012' },
      name: { stringValue: 'api-01' },
      status: { stringValue: 'RUNNING' },
      creationTimestamp: { stringValue: '2026-03-04T09:12:44.000Z' },
      labels: { structValue: { fields: { env: { stringValue: 'prod' } } } },
      deletionProtection: { boolValue: false },
      // As protobufjs exposes a oneof: the set member named by `kind`, the others null.
      cpuCount: { kind: 'numberValue', numberValue: 4, stringValue: null },
      disks: { listValue: { values: [{ structValue: { fields: { boot: { boolValue: true } } } }, { nullValue: 'NULL_VALUE' }] } },
    },
  };

  it('is handed over with a plain body, so the id, the name, the state and the labels are read', async () => {
    const [row] = await listed({ name: INSTANCE, assetType: 'compute.googleapis.com/Instance', resource: { location: 'europe-west1-b', data: struct } });

    expect(row?.resource?.data).toEqual({
      id: '4567890123456789012',
      name: 'api-01',
      status: 'RUNNING',
      creationTimestamp: '2026-03-04T09:12:44.000Z',
      labels: { env: 'prod' },
      deletionProtection: false,
      cpuCount: 4,
      disks: [{ boot: true }, null],
    });
    expect(row?.resource?.location).toBe('europe-west1-b');
    expect(assetOfAsset(row as Asset)).toMatchObject({
      instanceId: '4567890123456789012',
      displayName: 'api-01',
      state: 'RUNNING',
      labels: { env: 'prod' },
      createTime: '2026-03-04T09:12:44.000Z',
    });
  });

  it('keeps a body that is already plain, and a row that has none', async () => {
    const plain = { name: INSTANCE, assetType: 'compute.googleapis.com/Instance', resource: { data: { id: '4567890123456789012', name: 'api-01' } } };
    const bare = { name: '//storage.googleapis.com/b', assetType: 'storage.googleapis.com/Bucket' };

    expect(await listed(plain, bare)).toEqual([plain, bare]);
  });

  it('does not take a body with a `fields` property of its own for a `Struct`', async () => {
    const index = { name: '//firestore.googleapis.com/x', assetType: 'firestore.googleapis.com/Index', resource: { data: { fields: [{ fieldPath: 'a' }], state: 'READY' } } };
    const table = { name: '//example.googleapis.com/t', assetType: 'example.googleapis.com/Table', resource: { data: { fields: { a: 'string' } } } };

    expect(await listed(index, table)).toEqual([index, table]);
  });
});
