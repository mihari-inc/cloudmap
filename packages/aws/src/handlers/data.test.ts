// SPDX-License-Identifier: MIT

/** The RDS cluster and ElastiCache replication-group paths the estate fixture leaves idle. */
import { resourceId } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { nodeContext } from '../normalize/node.js';
import { awsFailure, createRecordedApi } from '../testing.js';
import { elastiCacheHandler } from './elasticache.js';
import { rdsHandler } from './rds.js';
import type { ScanContext } from './runtime.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';
const CLUSTER_ARN = `arn:aws:rds:${REGION}:${ACCOUNT}:cluster:orders`;
const MEMBER_ARN = `arn:aws:rds:${REGION}:${ACCOUNT}:db:orders-1`;
const GROUP_ARN = `arn:aws:elasticache:${REGION}:${ACCOUNT}:replicationgroup:sessions`;
const NODE_ARN = `arn:aws:elasticache:${REGION}:${ACCOUNT}:cluster:sessions-001`;

const ctx = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: REGION,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

const AURORA = {
  'rds:DescribeDBInstances': {
    DBInstances: [
      {
        DBInstanceIdentifier: 'orders-1',
        DBInstanceArn: MEMBER_ARN,
        Engine: 'aurora-postgresql',
        DBInstanceStatus: 'available',
        DBClusterIdentifier: 'orders',
        AllocatedStorage: 100,
        PubliclyAccessible: true,
        DBSubnetGroup: { DBSubnetGroupName: 'orders-subnets', VpcId: 'vpc-1' },
        VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-db' }],
        Endpoint: { Address: 'orders-1.rds.amazonaws.com', Port: 5432 },
      },
    ],
  },
  'rds:DescribeDBClusters': {
    DBClusters: [
      {
        DBClusterIdentifier: 'orders',
        DBClusterArn: CLUSTER_ARN,
        Engine: 'aurora-postgresql',
        Status: 'available',
        DBSubnetGroup: 'orders-subnets',
        Endpoint: 'orders.cluster-abc.eu-west-1.rds.amazonaws.com',
        ReaderEndpoint: 'orders.cluster-ro-abc.eu-west-1.rds.amazonaws.com',
        Port: 5432,
        VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-db' }],
        ClusterCreateTime: '2026-01-01T00:00:00.000Z',
      },
    ],
  },
  'rds:DescribeDBSubnetGroups': {
    DBSubnetGroups: [
      { DBSubnetGroupName: 'orders-subnets', VpcId: 'vpc-1', Subnets: [{ SubnetIdentifier: 'subnet-a' }, { SubnetIdentifier: 'subnet-b' }] },
    ],
  },
  'rds:ListTagsForResource': { TagList: [{ Key: 'env', Value: 'prod' }] },
};

describe('rds handler', () => {
  it('normalises a cluster and its member, and links the member to the cluster', async () => {
    const batch = await rdsHandler.run(ctx(AURORA));
    const byNative = new Map(batch.resources.map((resource) => [resource.nativeId, resource]));
    expect(byNative.get(CLUSTER_ARN)?.kind).toBe('database');
    expect(byNative.get(CLUSTER_ARN)?.network?.dnsNames).toHaveLength(2);
    expect(byNative.get(MEMBER_ARN)?.tags).toEqual({ env: 'prod' });
    const memberId = await resourceId('aws', 'AWS::RDS::DBInstance', ACCOUNT, MEMBER_ARN);
    const clusterId = await resourceId('aws', 'AWS::RDS::DBCluster', ACCOUNT, CLUSTER_ARN);
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'member_of', from: memberId, to: clusterId }));
  });

  it('places both the cluster and the member in the subnet group first subnet', async () => {
    const batch = await rdsHandler.run(ctx(AURORA));
    const subnetId = await resourceId('aws', 'AWS::EC2::Subnet', ACCOUNT, `arn:aws:ec2:${REGION}:${ACCOUNT}:subnet/subnet-a`);
    expect(batch.resources.every((resource) => resource.placement?.subnetId === subnetId)).toBe(true);
    expect(batch.relationships.filter((edge) => edge.type === 'contains' && edge.from === subnetId)).toHaveLength(2);
  });

  it('marks a publicly accessible instance public and secures both by the VPC group', async () => {
    const batch = await rdsHandler.run(ctx(AURORA));
    const member = batch.resources.find((resource) => resource.nativeId === MEMBER_ARN);
    expect(member?.exposure).toBe('public');
    expect(batch.relationships.filter((edge) => edge.type === 'secured_by')).toHaveLength(2);
  });

  it('keeps the clusters when the instance listing is denied', async () => {
    const batch = await rdsHandler.run(ctx({ ...AURORA, 'rds:DescribeDBInstances': awsFailure('AccessDeniedException') }));
    expect(batch.resources.map((resource) => resource.nativeId)).toEqual([CLUSTER_ARN]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'rds', status: 'denied' }));
  });
});

const REDIS = {
  'elasticache:DescribeCacheClusters': {
    CacheClusters: [
      {
        CacheClusterId: 'sessions-001',
        ARN: NODE_ARN,
        Engine: 'redis',
        CacheClusterStatus: 'available',
        NumCacheNodes: 1,
        ReplicationGroupId: 'sessions',
        CacheSubnetGroupName: 'cache-subnets',
        PreferredAvailabilityZone: 'Multiple',
        SecurityGroups: [{ SecurityGroupId: 'sg-db' }],
      },
    ],
  },
  'elasticache:DescribeReplicationGroups': {
    ReplicationGroups: [
      {
        ReplicationGroupId: 'sessions',
        ARN: GROUP_ARN,
        Status: 'available',
        ClusterEnabled: false,
        ConfigurationEndpoint: { Address: 'sessions.cfg.euw1.cache.amazonaws.com', Port: 6379 },
      },
    ],
  },
  'elasticache:DescribeCacheSubnetGroups': {
    CacheSubnetGroups: [{ CacheSubnetGroupName: 'cache-subnets', VpcId: 'vpc-1', Subnets: [{ SubnetIdentifier: 'subnet-a' }] }],
  },
  'elasticache:ListTagsForResource': { TagList: [] },
};

describe('elasticache handler', () => {
  it('normalises a node and its replication group and links them', async () => {
    const batch = await elastiCacheHandler.run(ctx(REDIS));
    expect(batch.resources.map((resource) => resource.nativeId).sort()).toEqual([NODE_ARN, GROUP_ARN].sort());
    expect(batch.resources.every((resource) => resource.kind === 'cache')).toBe(true);
    const nodeIdValue = await resourceId('aws', 'AWS::ElastiCache::CacheCluster', ACCOUNT, NODE_ARN);
    const groupId = await resourceId('aws', 'AWS::ElastiCache::ReplicationGroup', ACCOUNT, GROUP_ARN);
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'member_of', from: nodeIdValue, to: groupId }));
  });

  it('drops the placeholder "Multiple" availability zone rather than storing it', async () => {
    const batch = await elastiCacheHandler.run(ctx(REDIS));
    expect(batch.resources.find((resource) => resource.nativeId === NODE_ARN)?.scope.zone).toBeUndefined();
  });

  it('keeps the nodes when the replication-group listing is throttled to exhaustion', async () => {
    const batch = await elastiCacheHandler.run(
      ctx({ ...REDIS, 'elasticache:DescribeReplicationGroups': awsFailure('ThrottlingException') }),
    );
    expect(batch.resources.map((resource) => resource.nativeId)).toEqual([NODE_ARN]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'elasticache', status: 'throttled' }));
  });
});
