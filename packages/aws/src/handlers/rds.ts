// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * RDS instances and clusters — and, through the same two listings, DocumentDB
 * and Neptune.
 *
 * §7.1 places a database in its subnet group's subnets and secures it with its
 * VPC security groups. The subnet group itself is not a node — 03-ARCHITECTURE.md
 * §6.1 has no row for one — it is read for the placement it implies.
 *
 * DocumentDB and Neptune are RDS control-plane resources: they answer
 * `rds:DescribeDBClusters` and `rds:DescribeDBInstances`, they carry `rds:` ARNs,
 * and the only thing that distinguishes them is `Engine`. FR-DIS-15 therefore
 * costs no new action here — just the type decision {@link typeOfEngine} makes,
 * so the map says "DocumentDB" where the console does instead of calling a
 * document store a relational one.
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readBoolean, readNumber, readObjects, readString } from '../read.js';
import type { Json } from '../read.js';
import { securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const DB_INSTANCE = 'AWS::RDS::DBInstance';
const DB_CLUSTER = 'AWS::RDS::DBCluster';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

/** `Engine` values that are not RDS, and the CloudFormation namespace each one belongs to. */
const ENGINE_NAMESPACES: Readonly<Record<string, string>> = Object.freeze({ docdb: 'DocDB', neptune: 'Neptune' });

/**
 * The CloudFormation type of one cluster or instance.
 *
 * @param engine - the `Engine` member; `aurora-postgresql`, `docdb`, `neptune`…
 * @param suffix - `DBCluster` or `DBInstance`.
 * @returns the RDS type unless the engine names a service of its own.
 */
const typeOfEngine = (engine: string | undefined, suffix: 'DBCluster' | 'DBInstance'): string => {
  const namespace = engine === undefined ? undefined : ENGINE_NAMESPACES[engine.toLowerCase()];
  if (namespace !== undefined) return `AWS::${namespace}::${suffix}`;
  return suffix === 'DBCluster' ? DB_CLUSTER : DB_INSTANCE;
};

/** Subnet ids of a `DBSubnetGroup` payload, in the order the API lists them. */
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

const tagsFor = async (ctx: ScanContext, arn: string) => {
  const listed = await listItems(ctx, 'rds', 'rds:ListTagsForResource', { ResourceName: arn }, 'TagList');
  return { tags: tagsOf({ TagList: listed.value }), coverage: listed.coverage };
};

const instancePiece = async (ctx: ScanContext, item: Json, groups: ReadonlyMap<string, Json>) => {
  const arn = readString(item, 'DBInstanceArn');
  const identifier = readString(item, 'DBInstanceIdentifier');
  if (arn === undefined || identifier === undefined) return undefined;
  const subnetGroup = groups.get(readString(item, 'DBSubnetGroup.DBSubnetGroupName') ?? '') ?? item['DBSubnetGroup'];
  const subnetGroupJson = typeof subnetGroup === 'object' && subnetGroup !== null ? (subnetGroup as Json) : undefined;
  const subnets = subnetsOf(subnetGroupJson);
  const vpcId = readString(subnetGroupJson ?? {}, 'VpcId') ?? readString(item, 'DBSubnetGroup.VpcId');
  const endpoint = readString(item, 'Endpoint.Address');
  const zone = readString(item, 'AvailabilityZone');
  const [networkId, parentSubnet] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const tagged = await tagsFor(ctx, arn);
  const publiclyAccessible = readBoolean(item, 'PubliclyAccessible');
  const resource = await buildNode(ctx.node, {
    type: typeOfEngine(readString(item, 'Engine'), 'DBInstance'),
    nativeId: arn,
    name: displayName(tagged.tags, identifier),
    akas: [identifier],
    region: ctx.region,
    ...(zone === undefined ? {} : { zone }),
    stateRaw: readString(item, 'DBInstanceStatus'),
    tags: tagged.tags,
    network: {
      dnsNames: endpoint === undefined ? [] : [endpoint],
      ports: readNumber(item, 'Endpoint.Port') === undefined ? [] : [readNumber(item, 'Endpoint.Port') as number],
    },
    exposure: publiclyAccessible === true ? 'public' : 'internal',
    size: { storageGb: readNumber(item, 'AllocatedStorage') },
    ...(networkId === undefined && parentSubnet === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(parentSubnet === undefined ? {} : { subnetId: parentSubnet }) } }),
    createdAt: readString(item, 'InstanceCreateTime'),
    raw: item,
  });
  const clusterId = readString(item, 'DBClusterIdentifier');
  const relationships: readonly Relationship[] = [
    ...(parentSubnet === undefined ? [] : [edge('contains', parentSubnet, resource.id)]),
    ...(await Promise.all(
      subnets.slice(1).map(async (id) => edge('member_of', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, id)))),
    )),
    ...(await Promise.all(
      securityGroupsOf(item).map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
    )),
    ...(clusterId === undefined
      ? []
      : [edge('member_of', resource.id, await nodeId(ctx, typeOfEngine(readString(item, 'Engine'), 'DBCluster'), clusterArn(ctx, clusterId)))]),
  ];
  return { resource, relationships, coverage: tagged.coverage };
};

const clusterArn = (ctx: ScanContext, identifier: string): string =>
  `arn:${ctx.node.partition}:rds:${ctx.region}:${ctx.node.account}:cluster:${identifier}`;

const clusterPiece = async (ctx: ScanContext, item: Json, groups: ReadonlyMap<string, Json>) => {
  const arn = readString(item, 'DBClusterArn');
  const identifier = readString(item, 'DBClusterIdentifier');
  if (arn === undefined || identifier === undefined) return undefined;
  const subnetGroup = groups.get(readString(item, 'DBSubnetGroup') ?? '');
  const subnets = subnetsOf(subnetGroup);
  const vpcId = readString(subnetGroup ?? {}, 'VpcId');
  const [networkId, parentSubnet] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const tagged = await tagsFor(ctx, arn);
  const endpoints = [readString(item, 'Endpoint'), readString(item, 'ReaderEndpoint')].filter(
    (value): value is string => value !== undefined,
  );
  const resource = await buildNode(ctx.node, {
    type: typeOfEngine(readString(item, 'Engine'), 'DBCluster'),
    nativeId: arn,
    name: displayName(tagged.tags, identifier),
    akas: [identifier],
    region: ctx.region,
    stateRaw: readString(item, 'Status'),
    tags: tagged.tags,
    network: { dnsNames: endpoints, ports: readNumber(item, 'Port') === undefined ? [] : [readNumber(item, 'Port') as number] },
    exposure: 'internal',
    ...(networkId === undefined && parentSubnet === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(parentSubnet === undefined ? {} : { subnetId: parentSubnet }) } }),
    createdAt: readString(item, 'ClusterCreateTime'),
    raw: item,
  });
  const relationships: readonly Relationship[] = [
    ...(parentSubnet === undefined ? [] : [edge('contains', parentSubnet, resource.id)]),
    ...(await Promise.all(
      securityGroupsOf(item).map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
    )),
  ];
  return { resource, relationships, coverage: tagged.coverage };
};

/** RDS instances and clusters, once per region. */
export const rdsHandler: ServiceHandler = Object.freeze({
  service: 'rds' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const [instances, clusters, subnetGroups] = await Promise.all([
      listItems(ctx, 'rds', 'rds:DescribeDBInstances', {}, 'DBInstances'),
      listItems(ctx, 'rds', 'rds:DescribeDBClusters', {}, 'DBClusters'),
      listItems(ctx, 'rds', 'rds:DescribeDBSubnetGroups', {}, 'DBSubnetGroups'),
    ]);
    const groups = new Map(
      subnetGroups.value.flatMap((group) => {
        const name = readString(group, 'DBSubnetGroupName');
        return name === undefined ? [] : [[name, group] as const];
      }),
    );
    const pieces = (
      await Promise.all([
        ...instances.value.map((item) => instancePiece(ctx, item, groups)),
        ...clusters.value.map((item) => clusterPiece(ctx, item, groups)),
      ])
    ).filter((piece): piece is NonNullable<typeof piece> => piece !== undefined);
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [
        ...instances.coverage,
        ...clusters.coverage,
        ...subnetGroups.coverage,
        ...pieces.flatMap((piece) => piece.coverage),
        okRow(ctx, 'rds', resources.length),
      ],
    };
  },
});
