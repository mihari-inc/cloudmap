// SPDX-License-Identifier: MIT

/**
 * ElastiCache cache clusters and replication groups.
 *
 * As for RDS, the subnet group is read for the placement it implies and is not
 * a node of its own (03-ARCHITECTURE.md §6.1).
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readObjects, readString } from '../read.js';
import type { Json } from '../read.js';
import { securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const CACHE_CLUSTER = 'AWS::ElastiCache::CacheCluster';
const REPLICATION_GROUP = 'AWS::ElastiCache::ReplicationGroup';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

const subnetsOf = (group: Json | undefined): readonly string[] =>
  group === undefined
    ? []
    : readObjects(group, 'Subnets').flatMap((subnet) => {
        const id = readString(subnet, 'SubnetIdentifier');
        return id === undefined ? [] : [id];
      });

const tagsFor = async (ctx: ScanContext, arn: string) => {
  const listed = await listItems(ctx, 'elasticache', 'elasticache:ListTagsForResource', { ResourceName: arn }, 'TagList');
  return { tags: tagsOf({ TagList: listed.value }), coverage: listed.coverage };
};

const placementOf = async (ctx: ScanContext, group: Json | undefined) => {
  const subnets = subnetsOf(group);
  const vpcId = readString(group ?? {}, 'VpcId');
  const [networkId, subnetId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  return { networkId, subnetId, subnets };
};

const securityGroupsOf = (item: Json): readonly string[] =>
  readObjects(item, 'SecurityGroups').flatMap((group) => {
    const id = readString(group, 'SecurityGroupId');
    return id === undefined ? [] : [id];
  });

const cachePiece = async (ctx: ScanContext, item: Json, groups: ReadonlyMap<string, Json>) => {
  const arn = readString(item, 'ARN');
  const identifier = readString(item, 'CacheClusterId');
  if (arn === undefined || identifier === undefined) return undefined;
  const placement = await placementOf(ctx, groups.get(readString(item, 'CacheSubnetGroupName') ?? ''));
  const tagged = await tagsFor(ctx, arn);
  const endpoint = readString(item, 'ConfigurationEndpoint.Address');
  const zone = readString(item, 'PreferredAvailabilityZone');
  const resource = await buildNode(ctx.node, {
    type: CACHE_CLUSTER,
    nativeId: arn,
    name: displayName(tagged.tags, identifier),
    akas: [identifier],
    region: ctx.region,
    ...(zone !== undefined && zone !== 'Multiple' ? { zone } : {}),
    stateRaw: readString(item, 'CacheClusterStatus'),
    tags: tagged.tags,
    network: { dnsNames: endpoint === undefined ? [] : [endpoint] },
    exposure: 'internal',
    size: { cpu: readNumber(item, 'NumCacheNodes') },
    ...(placement.networkId === undefined && placement.subnetId === undefined
      ? {}
      : {
          placement: {
            ...(placement.networkId === undefined ? {} : { networkId: placement.networkId }),
            ...(placement.subnetId === undefined ? {} : { subnetId: placement.subnetId }),
          },
        }),
    raw: item,
  });
  const replicationGroupId = readString(item, 'ReplicationGroupId');
  const relationships: readonly Relationship[] = [
    ...(placement.subnetId === undefined ? [] : [edge('contains', placement.subnetId, resource.id)]),
    ...(await Promise.all(
      securityGroupsOf(item).map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
    )),
    ...(replicationGroupId === undefined
      ? []
      : [edge('member_of', resource.id, await nodeId(ctx, REPLICATION_GROUP, replicationGroupArn(ctx, replicationGroupId)))]),
  ];
  return { resource, relationships, coverage: tagged.coverage };
};

const replicationGroupArn = (ctx: ScanContext, id: string): string =>
  `arn:${ctx.node.partition}:elasticache:${ctx.region}:${ctx.node.account}:replicationgroup:${id}`;

const replicationPiece = async (ctx: ScanContext, item: Json) => {
  const identifier = readString(item, 'ReplicationGroupId');
  if (identifier === undefined) return undefined;
  const arn = readString(item, 'ARN') ?? replicationGroupArn(ctx, identifier);
  const tagged = await tagsFor(ctx, arn);
  const endpoint = readString(item, 'ConfigurationEndpoint.Address');
  const resource = await buildNode(ctx.node, {
    type: REPLICATION_GROUP,
    nativeId: arn,
    name: displayName(tagged.tags, identifier),
    akas: [identifier],
    region: ctx.region,
    stateRaw: readString(item, 'Status'),
    tags: tagged.tags,
    network: { dnsNames: endpoint === undefined ? [] : [endpoint] },
    exposure: 'internal',
    raw: item,
  });
  return { resource, relationships: [] as readonly Relationship[], coverage: tagged.coverage };
};

/** ElastiCache clusters and replication groups, once per region. */
export const elastiCacheHandler: ServiceHandler = Object.freeze({
  service: 'elasticache' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const [caches, replication, subnetGroups] = await Promise.all([
      listItems(ctx, 'elasticache', 'elasticache:DescribeCacheClusters', {}, 'CacheClusters'),
      listItems(ctx, 'elasticache', 'elasticache:DescribeReplicationGroups', {}, 'ReplicationGroups'),
      listItems(ctx, 'elasticache', 'elasticache:DescribeCacheSubnetGroups', {}, 'CacheSubnetGroups'),
    ]);
    const groups = new Map(
      subnetGroups.value.flatMap((group) => {
        const name = readString(group, 'CacheSubnetGroupName');
        return name === undefined ? [] : [[name, group] as const];
      }),
    );
    const pieces = (
      await Promise.all([
        ...caches.value.map((item) => cachePiece(ctx, item, groups)),
        ...replication.value.map((item) => replicationPiece(ctx, item)),
      ])
    ).filter((piece): piece is NonNullable<typeof piece> => piece !== undefined);
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [
        ...caches.coverage,
        ...replication.coverage,
        ...subnetGroups.coverage,
        ...pieces.flatMap((piece) => piece.coverage),
        okRow(ctx, 'elasticache', resources.length),
      ],
    };
  },
});
