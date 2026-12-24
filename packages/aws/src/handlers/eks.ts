// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * EKS clusters and their managed node groups.
 *
 * The §7.1 rule `EKS Nodegroup → ASG → Instances` is what makes a Kubernetes
 * snapshot and an AWS snapshot line up: the node group points at the Auto
 * Scaling group, whose instances carry the `aws:///<zone>/<instance>` aka that a
 * `Node.spec.providerID` resolves to.
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readObjects, readString, readStrings, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { getOne, listStrings, nodeId, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { tagsOf } from './tags.js';

const CLUSTER = 'AWS::EKS::Cluster';
const NODEGROUP = 'AWS::EKS::Nodegroup';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

const nodegroupPiece = async (ctx: ScanContext, clusterId: string, item: Json) => {
  const arn = readString(item, 'nodegroupArn');
  const name = readString(item, 'nodegroupName');
  if (arn === undefined || name === undefined) return undefined;
  const subnets = readStrings(item, 'subnets');
  const parentSubnet = subnets[0] === undefined ? undefined : await nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0]));
  const resource = await buildNode(ctx.node, {
    type: NODEGROUP,
    nativeId: arn,
    name,
    akas: [name],
    region: ctx.region,
    stateRaw: readString(item, 'status'),
    tags: tagsOf(item),
    size: { cpu: readNumber(item, 'scalingConfig.desiredSize') },
    ...(parentSubnet === undefined ? {} : { placement: { subnetId: parentSubnet } }),
    createdAt: readString(item, 'createdAt'),
    raw: item,
  });
  // An Auto Scaling group's ARN carries a server-generated segment, so it cannot
  // be constructed from the group's name: the edge is resolved on the name aka.
  const pending: readonly PendingEdge[] = readObjects(item, 'resources.autoScalingGroups').flatMap((group) => {
    const groupName = readString(group, 'name');
    return groupName === undefined ? [] : [{ type: 'member_of' as const, from: resource.id, toAka: groupName, reverse: true }];
  });
  return { resource, relationships: [edge('contains', clusterId, resource.id)], pending };
};

const clusterPiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'arn');
  const name = readString(item, 'name');
  if (arn === undefined || name === undefined) return undefined;
  const vpcId = readString(item, 'resourcesVpcConfig.vpcId');
  const endpoint = readString(item, 'endpoint');
  const networkId = vpcId === undefined ? undefined : await nodeId(ctx, VPC, vpcArn(ctx, vpcId));
  const resource = await buildNode(ctx.node, {
    type: CLUSTER,
    nativeId: arn,
    name,
    akas: [name, ...(readString(item, 'identity.oidc.issuer') === undefined ? [] : [readString(item, 'identity.oidc.issuer') as string])],
    region: ctx.region,
    stateRaw: readString(item, 'status'),
    tags: tagsOf(item),
    network: { dnsNames: endpoint === undefined ? [] : [endpoint] },
    exposure: readString(item, 'resourcesVpcConfig.endpointPublicAccess') === 'false' ? 'internal' : 'unknown',
    ...(networkId === undefined ? {} : { placement: { networkId } }),
    createdAt: readString(item, 'createdAt'),
    raw: item,
  });
  const secured = await Promise.all(
    readStrings(item, 'resourcesVpcConfig.securityGroupIds').map(async (groupId) =>
      edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, groupId))),
    ),
  );
  const relationships: readonly Relationship[] = [
    ...(networkId === undefined ? [] : [edge('contains', networkId, resource.id)]),
    ...secured,
  ];
  return { resource, relationships };
};

const scanCluster = async (ctx: ScanContext, name: string) => {
  const described = await getOne(ctx, 'eks', 'eks:DescribeCluster', { name });
  const cluster = described.value === undefined ? undefined : await clusterPiece(ctx, readWrapped(described.value, 'cluster'));
  if (cluster === undefined) return { resources: [], relationships: [], pending: [], coverage: described.coverage };
  const groupNames = await listStrings(ctx, 'eks', 'eks:ListNodegroups', { clusterName: name }, 'nodegroups');
  const groups = await Promise.all(
    groupNames.value.map(async (groupName) => {
      const response = await getOne(ctx, 'eks', 'eks:DescribeNodegroup', { clusterName: name, nodegroupName: groupName });
      const piece =
        response.value === undefined
          ? undefined
          : await nodegroupPiece(ctx, cluster.resource.id, readWrapped(response.value, 'nodegroup'));
      return { piece, coverage: response.coverage };
    }),
  );
  const pieces = groups.flatMap((entry) => (entry.piece === undefined ? [] : [entry.piece]));
  return {
    resources: [cluster.resource, ...pieces.map((piece) => piece.resource)],
    relationships: [...cluster.relationships, ...pieces.flatMap((piece) => piece.relationships)],
    pending: pieces.flatMap((piece) => piece.pending),
    coverage: [...described.coverage, ...groupNames.coverage, ...groups.flatMap((entry) => entry.coverage)],
  };
};

/** EKS clusters and node groups, once per region. */
export const eksHandler: ServiceHandler = Object.freeze({
  service: 'eks' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listStrings(ctx, 'eks', 'eks:ListClusters', {}, 'clusters');
    const batches = await Promise.all(listed.value.map((name) => scanCluster(ctx, name)));
    const resources = batches.flatMap((batch) => batch.resources);
    return {
      resources,
      relationships: batches.flatMap((batch) => batch.relationships),
      pending: batches.flatMap((batch) => batch.pending),
      coverage: [...listed.coverage, ...batches.flatMap((batch) => batch.coverage), okRow(ctx, 'eks', resources.length)],
    };
  },
});
