// SPDX-License-Identifier: MIT

/** Redshift, OpenSearch, Kinesis and EventBridge: the data-plane half of FR-DIS-15. */
import { resourceId } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import {
  EVENTBRIDGE_FIXTURE,
  KINESIS_FIXTURE,
  LONGTAIL_ARNS,
  OPENSEARCH_FIXTURE,
  REDSHIFT_FIXTURE,
} from '../__fixtures__/longtail.js';
import { nodeContext } from '../normalize/node.js';
import { awsFailure, createRecordedApi } from '../testing.js';
import { eventBridgeHandler } from './eventbridge.js';
import { kinesisHandler } from './kinesis.js';
import { openSearchHandler } from './opensearch.js';
import { redshiftHandler } from './redshift.js';
import type { ScanContext } from './runtime.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';

const ctx = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: REGION,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

const ec2Id = (type: string, resource: string): Promise<string> =>
  resourceId('aws', type, ACCOUNT, `arn:aws:ec2:${REGION}:${ACCOUNT}:${resource}`);

describe('redshift handler', () => {
  it('emits one database node with its endpoint, node count and tags', async () => {
    const batch = await redshiftHandler.run(ctx(REDSHIFT_FIXTURE));
    const cluster = batch.resources[0];
    expect(cluster?.nativeId).toBe(LONGTAIL_ARNS.redshiftCluster);
    expect(cluster?.kind).toBe('database');
    expect(cluster?.tags).toEqual({ env: 'prod' });
    expect(cluster?.network?.dnsNames).toEqual(['analytics.abc.eu-west-1.redshift.amazonaws.com']);
    expect(cluster?.network?.ports).toEqual([5439]);
    expect(cluster?.size?.cpu).toBe(2);
    expect(cluster?.exposure).toBe('internal');
  });

  it('places the cluster in the first subnet of its subnet group and secures it by its VPC groups', async () => {
    const batch = await redshiftHandler.run(ctx(REDSHIFT_FIXTURE));
    const first = await ec2Id('AWS::EC2::Subnet', 'subnet/subnet-a');
    const group = await ec2Id('AWS::EC2::SecurityGroup', 'security-group/sg-db');
    expect(batch.resources[0]?.placement?.subnetId).toBe(first);
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'contains', from: first, to: batch.resources[0]?.id }),
    );
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'secured_by', from: batch.resources[0]?.id, to: group }),
    );
  });

  it('marks a publicly accessible cluster public', async () => {
    const open = {
      'redshift:DescribeClusters': {
        Clusters: [{ ClusterIdentifier: 'analytics', ClusterStatus: 'available', PubliclyAccessible: true }],
      },
    };
    const batch = await redshiftHandler.run(ctx(open));
    expect(batch.resources[0]?.exposure).toBe('public');
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await redshiftHandler.run(ctx({ 'redshift:DescribeClusters': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'redshift', status: 'denied' }));
  });
});

describe('opensearch handler', () => {
  it('describes every listed domain and emits it as a database node', async () => {
    const batch = await openSearchHandler.run(ctx(OPENSEARCH_FIXTURE));
    const domain = batch.resources[0];
    expect(domain?.nativeId).toBe(LONGTAIL_ARNS.openSearchDomain);
    expect(domain?.kind).toBe('database');
    expect(domain?.name).toBe('logs');
    expect(domain?.network?.dnsNames).toEqual(['vpc-logs-abc.eu-west-1.es.amazonaws.com']);
    expect(domain?.size?.cpu).toBe(3);
    expect(domain?.size?.storageGb).toBe(100);
  });

  it('is internal and placed in its VPC options subnet, secured by its VPC groups', async () => {
    const batch = await openSearchHandler.run(ctx(OPENSEARCH_FIXTURE));
    const subnet = await ec2Id('AWS::EC2::Subnet', 'subnet/subnet-a');
    const group = await ec2Id('AWS::EC2::SecurityGroup', 'security-group/sg-db');
    expect(batch.resources[0]?.exposure).toBe('internal');
    expect(batch.resources[0]?.placement?.subnetId).toBe(subnet);
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'secured_by', from: batch.resources[0]?.id, to: group }),
    );
  });

  it('marks a domain without VPC options public, because its endpoint is on the internet', async () => {
    const open = {
      'opensearch:ListDomainNames': { DomainNames: [{ DomainName: 'public' }] },
      'opensearch:DescribeDomains': {
        DomainStatusList: [
          {
            DomainName: 'public',
            ARN: `arn:aws:es:${REGION}:${ACCOUNT}:domain/public`,
            Created: true,
            Endpoint: 'search-public.eu-west-1.es.amazonaws.com',
            ClusterConfig: { InstanceCount: 1 },
          },
        ],
      },
    };
    const batch = await openSearchHandler.run(ctx(open));
    expect(batch.resources[0]?.exposure).toBe('public');
  });

  it('issues no describe call when nothing is listed', async () => {
    const api = createRecordedApi({ 'opensearch:ListDomainNames': { DomainNames: [] } });
    const batch = await openSearchHandler.run({ ...ctx({}), api });
    expect(batch.resources).toEqual([]);
    expect(api.countOf('opensearch:DescribeDomains')).toBe(0);
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await openSearchHandler.run(ctx({ 'opensearch:ListDomainNames': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'opensearch', status: 'denied' }));
  });
});

describe('kinesis handler', () => {
  it('emits one stream node carrying the open shard count and retention', async () => {
    const batch = await kinesisHandler.run(ctx(KINESIS_FIXTURE));
    const stream = batch.resources[0];
    expect(stream?.nativeId).toBe(LONGTAIL_ARNS.stream);
    expect(stream?.kind).toBe('stream');
    expect(stream?.name).toBe('events');
    expect(stream?.size?.cpu).toBe(4);
    expect(stream?.state).toBe('running');
    expect(stream?.exposure).toBe('none');
  });

  it('keeps the stream when the summary call is denied', async () => {
    const batch = await kinesisHandler.run(
      ctx({ ...KINESIS_FIXTURE, 'kinesis:DescribeStreamSummary': awsFailure('AccessDeniedException') }),
    );
    expect(batch.resources).toHaveLength(1);
    expect(batch.resources[0]?.size).toBeUndefined();
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'kinesis', status: 'denied' }));
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await kinesisHandler.run(ctx({ 'kinesis:ListStreams': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'kinesis', status: 'denied' }));
  });
});

describe('eventbridge handler', () => {
  it('emits one topic node per event bus', async () => {
    const batch = await eventBridgeHandler.run(ctx(EVENTBRIDGE_FIXTURE));
    const bus = batch.resources[0];
    expect(bus?.nativeId).toBe(LONGTAIL_ARNS.eventBus);
    expect(bus?.kind).toBe('topic');
    expect(bus?.name).toBe('orders');
    expect(bus?.state).toBe('available');
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await eventBridgeHandler.run(ctx({ 'eventbridge:ListEventBuses': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'eventbridge', status: 'denied' }));
  });
});
