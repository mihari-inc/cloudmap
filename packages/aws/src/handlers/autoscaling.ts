// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * Auto Scaling groups.
 *
 * The §7.1 rule is `ASG → Instance` as `member_of` in the instance → group
 * direction, so a scaled-out fleet groups under its ASG instead of scattering
 * across the subnets. The launch-template lookup (`ec2:DescribeLaunchTemplateVersions`)
 * recovers the security groups a group's instances get; its coverage row is
 * attributed to `ec2`, because that is the API a denial comes from.
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readObjects, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import { autoScalingGroupArn, instanceArn, securityGroupArn, subnetArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const ASG = 'AWS::AutoScaling::AutoScalingGroup';
const INSTANCE = 'AWS::EC2::Instance';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const TARGET_GROUP = 'AWS::ElasticLoadBalancingV2::TargetGroup';

/** `VPCZoneIdentifier` is a comma-separated subnet list. */
const subnetsOf = (item: Json): readonly string[] =>
  (readString(item, 'VPCZoneIdentifier') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');

/** Security groups of a group's launch template, or an empty list when there is none. */
const templateSecurityGroups = async (ctx: ScanContext, item: Json) => {
  const templateId = readString(item, 'LaunchTemplate.LaunchTemplateId') ?? readString(item, 'MixedInstancesPolicy.LaunchTemplate.LaunchTemplateSpecification.LaunchTemplateId');
  if (templateId === undefined) return { groups: [] as readonly string[], coverage: [] };
  const version = readString(item, 'LaunchTemplate.Version') ?? '$Default';
  const listed = await listItems(
    ctx,
    'ec2',
    'ec2:DescribeLaunchTemplateVersions',
    { LaunchTemplateId: templateId, Versions: [version] },
    'LaunchTemplateVersions',
  );
  const groups = listed.value.flatMap((entry) => [
    ...readStrings(entry, 'LaunchTemplateData.SecurityGroupIds'),
    ...readObjects(entry, 'LaunchTemplateData.NetworkInterfaces').flatMap((nic) => readStrings(nic, 'Groups')),
  ]);
  return { groups: Array.from(new Set(groups)), coverage: listed.coverage };
};

const groupPiece = async (ctx: ScanContext, item: Json) => {
  const name = readString(item, 'AutoScalingGroupName');
  if (name === undefined) return undefined;
  const arn = readString(item, 'AutoScalingGroupARN') ?? autoScalingGroupArn(ctx, name);
  const tags = tagsOf(item);
  const subnets = subnetsOf(item);
  const parentSubnet = subnets[0] === undefined ? undefined : await nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0]));
  const template = await templateSecurityGroups(ctx, item);
  const resource = await buildNode(ctx.node, {
    type: ASG,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    state: 'available',
    tags,
    size: { cpu: readNumber(item, 'DesiredCapacity') },
    ...(parentSubnet === undefined ? {} : { placement: { subnetId: parentSubnet } }),
    createdAt: readString(item, 'CreatedTime'),
    raw: item,
  });
  const members = await Promise.all(
    readObjects(item, 'Instances')
      .flatMap((instance) => {
        const id = readString(instance, 'InstanceId');
        return id === undefined ? [] : [id];
      })
      .map(async (id) => edge('member_of', await nodeId(ctx, INSTANCE, instanceArn(ctx, id)), resource.id)),
  );
  const others = await Promise.all(
    subnets.slice(1).map(async (id) => edge('member_of', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, id)))),
  );
  const secured = await Promise.all(
    template.groups.map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
  );
  const targets = await Promise.all(
    readStrings(item, 'TargetGroupARNs').map(async (tgArn) =>
      edge('routes_to', await nodeId(ctx, TARGET_GROUP, tgArn), resource.id),
    ),
  );
  const relationships: readonly Relationship[] = [
    ...(parentSubnet === undefined ? [] : [edge('contains', parentSubnet, resource.id)]),
    ...members,
    ...others,
    ...secured,
    ...targets,
  ];
  return { resource, relationships, coverage: template.coverage };
};

/** Auto Scaling groups, once per region. */
export const autoScalingHandler: ServiceHandler = Object.freeze({
  service: 'autoscaling' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'autoscaling', 'autoscaling:DescribeAutoScalingGroups', {}, 'AutoScalingGroups');
    const pieces = (await Promise.all(listed.value.map((item) => groupPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'autoscaling', resources.length)],
    };
  },
});
