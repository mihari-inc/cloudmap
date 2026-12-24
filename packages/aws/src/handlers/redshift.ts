// SPDX-License-Identifier: MIT

/**
 * Redshift clusters.
 *
 * Shaped exactly like the RDS handler, for the same reason: the cluster subnet
 * group is read for the placement it implies and is not a node of its own
 * (03-ARCHITECTURE.md §6.1). `DescribeClusters` already returns the tags, so no
 * tag listing is requested.
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readBoolean, readNumber, readObjects, readString } from '../read.js';
import type { Json } from '../read.js';
import { redshiftClusterArn, securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const CLUSTER = 'AWS::Redshift::Cluster';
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

const securityGroupsOf = (item: Json): readonly string[] =>
  readObjects(item, 'VpcSecurityGroups').flatMap((group) => {
    const id = readString(group, 'VpcSecurityGroupId');
    return id === undefined ? [] : [id];
  });

const clusterPiece = async (ctx: ScanContext, item: Json, groups: ReadonlyMap<string, Json>) => {
  const identifier = readString(item, 'ClusterIdentifier');
  if (identifier === undefined) return undefined;
  const arn = redshiftClusterArn(ctx, identifier);
  const subnets = subnetsOf(groups.get(readString(item, 'ClusterSubnetGroupName') ?? ''));
  const vpcId = readString(item, 'VpcId');
  const [networkId, subnetId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const tags = tagsOf(item);
  const endpoint = readString(item, 'Endpoint.Address');
  const port = readNumber(item, 'Endpoint.Port');
  const zone = readString(item, 'AvailabilityZone');
  const resource = await buildNode(ctx.node, {
    type: CLUSTER,
    nativeId: arn,
    name: displayName(tags, identifier),
    akas: [identifier],
    region: ctx.region,
    ...(zone === undefined ? {} : { zone }),
    stateRaw: readString(item, 'ClusterStatus'),
    tags,
    network: {
      dnsNames: endpoint === undefined ? [] : [endpoint],
      ports: port === undefined ? [] : [port],
    },
    exposure: readBoolean(item, 'PubliclyAccessible') === true ? 'public' : 'internal',
    // A Redshift cluster is sized in nodes, which is the closest thing the wire
    // contract has to a compute dimension for it.
    size: { cpu: readNumber(item, 'NumberOfNodes') },
    ...(networkId === undefined && subnetId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetId === undefined ? {} : { subnetId }) } }),
    createdAt: readString(item, 'ClusterCreateTime'),
    raw: item,
  });
  const relationships: readonly Relationship[] = [
    ...(subnetId === undefined ? [] : [edge('contains', subnetId, resource.id)]),
    ...(await Promise.all(
      subnets.slice(1).map(async (id) => edge('member_of', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, id)))),
    )),
    ...(await Promise.all(
      securityGroupsOf(item).map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
    )),
  ];
  return { resource, relationships };
};

/** Redshift clusters, once per region. */
export const redshiftHandler: ServiceHandler = Object.freeze({
  service: 'redshift' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const [clusters, subnetGroups] = await Promise.all([
      listItems(ctx, 'redshift', 'redshift:DescribeClusters', {}, 'Clusters'),
      listItems(ctx, 'redshift', 'redshift:DescribeClusterSubnetGroups', {}, 'ClusterSubnetGroups'),
    ]);
    const groups = new Map(
      subnetGroups.value.flatMap((group) => {
        const name = readString(group, 'ClusterSubnetGroupName');
        return name === undefined ? [] : [[name, group] as const];
      }),
    );
    const pieces = (await Promise.all(clusters.value.map((item) => clusterPiece(ctx, item, groups)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [...clusters.coverage, ...subnetGroups.coverage, okRow(ctx, 'redshift', resources.length)],
    };
  },
});
