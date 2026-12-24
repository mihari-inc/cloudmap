// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * Elastic Load Balancing v2: load balancers, target groups and the chain
 * `LB → TargetGroup → instance | IP | Lambda` of 05-TECH-DOC.md §7.1.
 *
 * A load balancer spans several subnets. The containment rule of §7.1 keeps the
 * first subnet by availability-zone name as the parent and records the others as
 * `member_of`, so the tree stays a tree while the fan-out stays visible.
 *
 * Target-group members are named by instance id, IP or Lambda ARN; the IP case
 * cannot be turned into an ARN, so those edges are emitted as pending and
 * resolved against the scan's `akas` index.
 */
import type { Relationship, Resource } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readObjects, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import { securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const LOAD_BALANCER = 'AWS::ElasticLoadBalancingV2::LoadBalancer';
const TARGET_GROUP = 'AWS::ElasticLoadBalancingV2::TargetGroup';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';
const INSTANCE = 'AWS::EC2::Instance';

/** Subnets of a load balancer, ordered by availability-zone name (§7.1). */
const orderedSubnets = (item: Json): readonly string[] =>
  readObjects(item, 'AvailabilityZones')
    .flatMap((zone) => {
      const subnetId = readString(zone, 'SubnetId');
      return subnetId === undefined ? [] : [{ subnetId, zone: readString(zone, 'ZoneName') ?? '' }];
    })
    .sort((a, b) => (a.zone < b.zone ? -1 : a.zone > b.zone ? 1 : 0))
    .map((entry) => entry.subnetId);

interface Piece {
  readonly resource: Resource;
  readonly relationships: readonly Relationship[];
}

const loadBalancerPiece = async (ctx: ScanContext, item: Json, tags: Readonly<Record<string, string>>): Promise<Piece | undefined> => {
  const arn = readString(item, 'LoadBalancerArn');
  if (arn === undefined) return undefined;
  const name = readString(item, 'LoadBalancerName') ?? arn;
  const dnsName = readString(item, 'DNSName');
  const scheme = readString(item, 'Scheme');
  const subnets = orderedSubnets(item);
  const vpcId = readString(item, 'VpcId');
  const [parentSubnet, networkId] = await Promise.all([
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
  ]);
  const resource = await buildNode(ctx.node, {
    type: LOAD_BALANCER,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name, ...(dnsName === undefined ? [] : [dnsName]), ...subnets],
    region: ctx.region,
    stateRaw: readString(item, 'State.Code'),
    tags,
    network: { dnsNames: dnsName === undefined ? [] : [dnsName] },
    exposure: scheme === 'internet-facing' ? 'public' : 'internal',
    placement: { ...(networkId === undefined ? {} : { networkId }), ...(parentSubnet === undefined ? {} : { subnetId: parentSubnet }) },
    createdAt: readString(item, 'CreatedTime'),
    raw: item,
  });
  const others = await Promise.all(
    subnets.slice(1).map(async (subnetId) => edge('member_of', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, subnetId)))),
  );
  const secured = await Promise.all(
    readStrings(item, 'SecurityGroups').map(async (groupId) =>
      edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, groupId))),
    ),
  );
  return {
    resource,
    relationships: [...(parentSubnet === undefined ? [] : [edge('contains', parentSubnet, resource.id)]), ...others, ...secured],
  };
};

const targetGroupPiece = async (ctx: ScanContext, item: Json, tags: Readonly<Record<string, string>>): Promise<Piece | undefined> => {
  const arn = readString(item, 'TargetGroupArn');
  if (arn === undefined) return undefined;
  const name = readString(item, 'TargetGroupName') ?? arn;
  const vpcId = readString(item, 'VpcId');
  const port = readNumber(item, 'Port');
  const resource = await buildNode(ctx.node, {
    type: TARGET_GROUP,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    state: 'available',
    tags,
    network: { ports: port === undefined ? [] : [port] },
    raw: item,
  });
  const networkId = vpcId === undefined ? undefined : await nodeId(ctx, VPC, vpcArn(ctx, vpcId));
  const attached = await Promise.all(
    readStrings(item, 'LoadBalancerArns').map(async (lbArn) =>
      edge('routes_to', await nodeId(ctx, LOAD_BALANCER, lbArn), resource.id, {
        ...(port === undefined ? {} : { attrs: { port } }),
      }),
    ),
  );
  return {
    resource,
    relationships: [...(networkId === undefined ? [] : [edge('contains', networkId, resource.id)]), ...attached],
  };
};

/** `Target.Id` is an instance id, an IP or a Lambda ARN; only the first is ARN-derivable here. */
const targetEdges = async (ctx: ScanContext, groupId: string, health: readonly Json[], port: number | undefined) => {
  const rows = health.flatMap((entry) => {
    const id = readString(entry, 'Target.Id');
    if (id === undefined) return [];
    return [{ id, port: readNumber(entry, 'Target.Port') ?? port, state: readString(entry, 'TargetHealth.State') }];
  });
  const direct = await Promise.all(
    rows
      .filter((row) => row.id.startsWith('i-'))
      .map(async (row) =>
        edge('routes_to', groupId, await nodeId(ctx, INSTANCE, `arn:${ctx.node.partition}:ec2:${ctx.region}:${ctx.node.account}:instance/${row.id}`), {
          attrs: { ...(row.port === undefined ? {} : { port: row.port }), ...(row.state === undefined ? {} : { rule: row.state }) },
        }),
      ),
  );
  const pending: readonly PendingEdge[] = rows
    .filter((row) => !row.id.startsWith('i-'))
    .map((row) => ({
      type: 'routes_to' as const,
      from: groupId,
      toAka: row.id,
      attrs: { ...(row.port === undefined ? {} : { port: row.port }), ...(row.state === undefined ? {} : { rule: row.state }) },
    }));
  return { direct, pending };
};

const listenerEdges = async (ctx: ScanContext, lbArn: string, listeners: readonly Json[]): Promise<readonly Relationship[]> => {
  const lbId = await nodeId(ctx, LOAD_BALANCER, lbArn);
  return Promise.all(
    listeners.flatMap((listener) => {
      const port = readNumber(listener, 'Port');
      const protocol = readString(listener, 'Protocol');
      return readObjects(listener, 'DefaultActions').flatMap((action) => {
        const target = readString(action, 'TargetGroupArn');
        return target === undefined
          ? []
          : [
              nodeId(ctx, TARGET_GROUP, target).then((to) =>
                edge('routes_to', lbId, to, {
                  attrs: { ...(port === undefined ? {} : { port }), ...(protocol === undefined ? {} : { protocol }) },
                }),
              ),
            ];
      });
    }),
  );
};

const TAG_BATCH = 20;

const chunk = <T>(items: readonly T[], size: number): readonly (readonly T[])[] =>
  items.length === 0 ? [] : [items.slice(0, size), ...chunk(items.slice(size), size)];

/** `elasticloadbalancing:DescribeTags` takes up to 20 ARNs per call. */
const tagsByArn = async (ctx: ScanContext, arns: readonly string[]) => {
  const batches = await Promise.all(
    chunk(arns, TAG_BATCH).map((group) => listItems(ctx, 'elbv2', 'elbv2:DescribeTags', { ResourceArns: [...group] }, 'TagDescriptions')),
  );
  const rows = batches.flatMap((batch) => batch.value);
  const map = new Map(rows.flatMap((row) => {
    const arn = readString(row, 'ResourceArn');
    return arn === undefined ? [] : [[arn, tagsOf(row)] as const];
  }));
  return { map, coverage: batches.flatMap((batch) => batch.coverage) };
};

/** One listener listing per load balancer, folded into edges. */
const scanListeners = async (ctx: ScanContext, balancers: readonly Json[]) =>
  Promise.all(
    balancers.map(async (item) => {
      const arn = readString(item, 'LoadBalancerArn');
      if (arn === undefined) return { edges: [] as readonly Relationship[], coverage: [] };
      const listed = await listItems(ctx, 'elbv2', 'elbv2:DescribeListeners', { LoadBalancerArn: arn }, 'Listeners');
      return { edges: await listenerEdges(ctx, arn, listed.value), coverage: listed.coverage };
    }),
  );

/** One target-health listing per target group, folded into direct and pending edges. */
const scanTargetHealth = async (ctx: ScanContext, groups: readonly Json[]) =>
  Promise.all(
    groups.map(async (item) => {
      const arn = readString(item, 'TargetGroupArn');
      if (arn === undefined) return { direct: [] as readonly Relationship[], pending: [] as readonly PendingEdge[], coverage: [] };
      const listed = await listItems(ctx, 'elbv2', 'elbv2:DescribeTargetHealth', { TargetGroupArn: arn }, 'TargetHealthDescriptions');
      const derived = await targetEdges(ctx, await nodeId(ctx, TARGET_GROUP, arn), listed.value, readNumber(item, 'Port'));
      return { ...derived, coverage: listed.coverage };
    }),
  );

/** Every ARN of a region's load balancers and target groups, for the tag lookup. */
const taggableArns = (balancers: readonly Json[], groups: readonly Json[]): readonly string[] => [
  ...balancers.flatMap((item) => {
    const arn = readString(item, 'LoadBalancerArn');
    return arn === undefined ? [] : [arn];
  }),
  ...groups.flatMap((item) => {
    const arn = readString(item, 'TargetGroupArn');
    return arn === undefined ? [] : [arn];
  }),
];

/** Load balancers, target groups, listeners and target health, once per region. */
export const elbv2Handler: ServiceHandler = Object.freeze({
  service: 'elbv2' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const [balancers, groups] = await Promise.all([
      listItems(ctx, 'elbv2', 'elbv2:DescribeLoadBalancers', {}, 'LoadBalancers'),
      listItems(ctx, 'elbv2', 'elbv2:DescribeTargetGroups', {}, 'TargetGroups'),
    ]);
    const tags = await tagsByArn(ctx, taggableArns(balancers.value, groups.value));
    const lbPieces = await Promise.all(
      balancers.value.map((item) => loadBalancerPiece(ctx, item, tags.map.get(readString(item, 'LoadBalancerArn') ?? '') ?? {})),
    );
    const tgPieces = await Promise.all(
      groups.value.map((item) => targetGroupPiece(ctx, item, tags.map.get(readString(item, 'TargetGroupArn') ?? '') ?? {})),
    );
    const [listeners, health] = await Promise.all([scanListeners(ctx, balancers.value), scanTargetHealth(ctx, groups.value)]);
    const pieces = [...lbPieces, ...tgPieces].filter((piece): piece is Piece => piece !== undefined);
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: [
        ...pieces.flatMap((piece) => piece.relationships),
        ...listeners.flatMap((entry) => entry.edges),
        ...health.flatMap((entry) => entry.direct),
      ],
      pending: health.flatMap((entry) => entry.pending),
      coverage: [
        ...balancers.coverage,
        ...groups.coverage,
        ...tags.coverage,
        ...listeners.flatMap((entry) => entry.coverage),
        ...health.flatMap((entry) => entry.coverage),
        okRow(ctx, 'elbv2', resources.length),
      ],
    };
  },
});
