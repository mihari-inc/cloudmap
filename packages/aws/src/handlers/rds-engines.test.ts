// SPDX-License-Identifier: MIT

/**
 * DocumentDB and Neptune, the two engines FR-DIS-15 adds to the existing RDS
 * handler. They are read through `rds:DescribeDBClusters`, which the policy
 * already grants, so the whole change is a type decision taken from `Engine`.
 */
import { describe, expect, it } from 'vitest';

import { LONGTAIL_ARNS, RDS_ENGINES_FIXTURE } from '../__fixtures__/longtail.js';
import { nodeContext } from '../normalize/node.js';
import { createRecordedApi } from '../testing.js';
import { rdsHandler } from './rds.js';
import type { ScanContext } from './runtime.js';

const ACCOUNT = '123456789012';

const ctx = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: 'eu-west-1',
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

describe('rds engines', () => {
  it('types a docdb cluster as DocumentDB and a neptune cluster as Neptune', async () => {
    const batch = await rdsHandler.run(ctx(RDS_ENGINES_FIXTURE));
    const byNative = new Map(batch.resources.map((resource) => [resource.nativeId, resource]));
    expect(byNative.get(LONGTAIL_ARNS.docDbCluster)?.type).toBe('AWS::DocDB::DBCluster');
    expect(byNative.get(LONGTAIL_ARNS.neptuneCluster)?.type).toBe('AWS::Neptune::DBCluster');
  });

  it('types a docdb instance as a DocumentDB instance and keeps it a database on the map', async () => {
    const batch = await rdsHandler.run(ctx(RDS_ENGINES_FIXTURE));
    const instance = batch.resources.find((resource) => resource.nativeId === LONGTAIL_ARNS.docDbInstance);
    expect(instance?.type).toBe('AWS::DocDB::DBInstance');
    expect(instance?.kind).toBe('database');
    expect(instance?.service).toBe('docdb');
  });

  it('gives every engine the database kind, so none of them lands as unknown', async () => {
    const batch = await rdsHandler.run(ctx(RDS_ENGINES_FIXTURE));
    expect(new Set(batch.resources.map((resource) => resource.kind))).toEqual(new Set(['database']));
  });

  it('keeps an Aurora cluster on the plain RDS types', async () => {
    const aurora = {
      'rds:DescribeDBClusters': {
        DBClusters: [
          {
            DBClusterIdentifier: 'orders',
            DBClusterArn: `arn:aws:rds:eu-west-1:${ACCOUNT}:cluster:orders`,
            Engine: 'aurora-postgresql',
            Status: 'available',
          },
        ],
      },
    };
    const batch = await rdsHandler.run(ctx(aurora));
    expect(batch.resources[0]?.type).toBe('AWS::RDS::DBCluster');
  });
});
