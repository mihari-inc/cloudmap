// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * EC2 networking: VPCs, subnets, security groups, route tables, the three
 * gateway kinds, peering connections and transit-gateway attachments.
 *
 * Edge rules are the Workload Discovery on AWS ones listed in 05-TECH-DOC.md
 * §7.1 (`VpcId`/`SubnetId` → `contains`, `Associations[].SubnetId` →
 * `attached_to`, `Routes[]` → `routes_to`, `UserIdGroupPairs[]` → `peers_with`).
 */
import type { Relationship, Resource } from '@mihari/cloudmap';

import { buildNode } from '../normalize/node.js';
import { edge } from '../normalize/edge.js';
import { readObjects, readString } from '../read.js';
import type { Json } from '../read.js';
import {
  internetGatewayArn,
  natGatewayArn,
  peeringArn,
  routeTableArn,
  securityGroupArn,
  subnetArn,
  transitGatewayArn,
  transitGatewayAttachmentArn,
  vpcArn,
  vpnGatewayArn,
} from './refs.js';
import { listItems, nodeId } from './runtime.js';
import type { ScanContext, ServiceBatch } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const VPC = 'AWS::EC2::VPC';
const SUBNET = 'AWS::EC2::Subnet';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const ROUTE_TABLE = 'AWS::EC2::RouteTable';
const INTERNET_GATEWAY = 'AWS::EC2::InternetGateway';
const NAT_GATEWAY = 'AWS::EC2::NatGateway';
const VPN_GATEWAY = 'AWS::EC2::VPNGateway';
const PEERING = 'AWS::EC2::VPCPeeringConnection';
const TGW_ATTACHMENT = 'AWS::EC2::TransitGatewayAttachment';

/** A node plus the edges it contributes. */
interface Piece {
  readonly resource?: Resource;
  readonly relationships: readonly Relationship[];
}

const empty: Piece = Object.freeze({ relationships: Object.freeze([]) });

const assemble = (pieces: readonly Piece[]): Omit<ServiceBatch, 'coverage'> => ({
  resources: pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource])),
  relationships: pieces.flatMap((piece) => piece.relationships),
});

const vpcPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const vpcId = readString(item, 'VpcId');
  if (vpcId === undefined) return empty;
  const tags = tagsOf(item);
  return {
    resource: await buildNode(ctx.node, {
      type: VPC,
      nativeId: vpcArn(ctx, vpcId),
      name: displayName(tags, vpcId),
      akas: [vpcId],
      region: ctx.region,
      stateRaw: readString(item, 'State'),
      tags,
      raw: item,
    }),
    relationships: [],
  };
};

const subnetPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const subnetId = readString(item, 'SubnetId');
  if (subnetId === undefined) return empty;
  const vpcId = readString(item, 'VpcId');
  const arn = readString(item, 'SubnetArn') ?? subnetArn(ctx, subnetId);
  const tags = tagsOf(item);
  const networkId = vpcId === undefined ? undefined : await nodeId(ctx, VPC, vpcArn(ctx, vpcId));
  const resource = await buildNode(ctx.node, {
    type: SUBNET,
    nativeId: arn,
    name: displayName(tags, subnetId),
    akas: [subnetId],
    region: ctx.region,
    ...(readString(item, 'AvailabilityZone') === undefined ? {} : { zone: readString(item, 'AvailabilityZone') as string }),
    stateRaw: readString(item, 'State'),
    tags,
    ...(networkId === undefined ? {} : { placement: { networkId } }),
    raw: item,
  });
  return {
    resource,
    relationships: networkId === undefined ? [] : [edge('contains', networkId, resource.id)],
  };
};

const PROTOCOL_ANY = '-1';

const securityGroupPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const groupId = readString(item, 'GroupId');
  if (groupId === undefined) return empty;
  const vpcId = readString(item, 'VpcId');
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: SECURITY_GROUP,
    nativeId: securityGroupArn(ctx, groupId),
    name: displayName(tags, readString(item, 'GroupName') ?? groupId),
    akas: [groupId],
    region: ctx.region,
    state: 'available',
    tags,
    raw: item,
  });
  const parentId = vpcId === undefined ? undefined : await nodeId(ctx, VPC, vpcArn(ctx, vpcId));
  const peers = await Promise.all(
    readObjects(item, 'IpPermissions').flatMap((permission) =>
      readObjects(permission, 'UserIdGroupPairs').flatMap((pair) => {
        const peer = readString(pair, 'GroupId');
        if (peer === undefined || peer === groupId) return [];
        const protocol = readString(permission, 'IpProtocol');
        const port = permission['FromPort'];
        return [
          nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, peer)).then((to) =>
            edge('peers_with', resource.id, to, {
              attrs: {
                ...(typeof port === 'number' ? { port } : {}),
                ...(protocol === undefined || protocol === PROTOCOL_ANY ? {} : { protocol }),
              },
            }),
          ),
        ];
      }),
    ),
  );
  return {
    resource,
    relationships: [...(parentId === undefined ? [] : [edge('contains', parentId, resource.id)]), ...peers],
  };
};

/** `Routes[]` target members, in the order Workload Discovery reads them. */
const ROUTE_TARGETS: readonly { readonly member: string; readonly type: string; readonly arn: (ctx: ScanContext, id: string) => string }[] =
  Object.freeze([
    { member: 'GatewayId', type: INTERNET_GATEWAY, arn: internetGatewayArn },
    { member: 'NatGatewayId', type: NAT_GATEWAY, arn: natGatewayArn },
    { member: 'TransitGatewayId', type: TGW_ATTACHMENT, arn: transitGatewayArn },
    { member: 'VpcPeeringConnectionId', type: PEERING, arn: peeringArn },
  ]);

const routeEdges = async (ctx: ScanContext, item: Json, fromId: string): Promise<readonly Relationship[]> => {
  const targets = readObjects(item, 'Routes').flatMap((route) =>
    ROUTE_TARGETS.flatMap((target) => {
      const id = readString(route, target.member);
      if (id === undefined || id === 'local') return [];
      const type = id.startsWith('vgw-') ? VPN_GATEWAY : target.type;
      const arn = id.startsWith('vgw-') ? vpnGatewayArn(ctx, id) : target.arn(ctx, id);
      return [{ type, arn, destination: readString(route, 'DestinationCidrBlock') }];
    }),
  );
  return Promise.all(
    targets.map(async (target) =>
      edge('routes_to', fromId, await nodeId(ctx, target.type, target.arn), {
        ...(target.destination === undefined ? {} : { attrs: { path: target.destination } }),
      }),
    ),
  );
};

const routeTablePiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const routeTableId = readString(item, 'RouteTableId');
  if (routeTableId === undefined) return empty;
  const vpcId = readString(item, 'VpcId');
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: ROUTE_TABLE,
    nativeId: routeTableArn(ctx, routeTableId),
    name: displayName(tags, routeTableId),
    akas: [routeTableId],
    region: ctx.region,
    state: 'available',
    tags,
    raw: item,
  });
  const parentId = vpcId === undefined ? undefined : await nodeId(ctx, VPC, vpcArn(ctx, vpcId));
  const attached = await Promise.all(
    readObjects(item, 'Associations')
      .flatMap((association) => {
        const subnetId = readString(association, 'SubnetId');
        return subnetId === undefined ? [] : [subnetId];
      })
      .map(async (subnetId) => edge('attached_to', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, subnetId)))),
  );
  return {
    resource,
    relationships: [
      ...(parentId === undefined ? [] : [edge('contains', parentId, resource.id)]),
      ...attached,
      ...(await routeEdges(ctx, item, resource.id)),
    ],
  };
};

const internetGatewayPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const gatewayId = readString(item, 'InternetGatewayId');
  if (gatewayId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: INTERNET_GATEWAY,
    nativeId: internetGatewayArn(ctx, gatewayId),
    name: displayName(tags, gatewayId),
    akas: [gatewayId],
    region: ctx.region,
    state: 'available',
    exposure: 'public',
    tags,
    raw: item,
  });
  const parents = await Promise.all(
    readObjects(item, 'Attachments')
      .flatMap((attachment) => {
        const vpcId = readString(attachment, 'VpcId');
        return vpcId === undefined ? [] : [vpcId];
      })
      .map(async (vpcId) => edge('contains', await nodeId(ctx, VPC, vpcArn(ctx, vpcId)), resource.id)),
  );
  return { resource, relationships: parents };
};

const natGatewayPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const gatewayId = readString(item, 'NatGatewayId');
  if (gatewayId === undefined) return empty;
  const subnetId = readString(item, 'SubnetId');
  const vpcId = readString(item, 'VpcId');
  const tags = tagsOf(item);
  const addresses = readObjects(item, 'NatGatewayAddresses');
  const publicIps = addresses.flatMap((address) => {
    const ip = readString(address, 'PublicIp');
    return ip === undefined ? [] : [ip];
  });
  const privateIps = addresses.flatMap((address) => {
    const ip = readString(address, 'PrivateIp');
    return ip === undefined ? [] : [ip];
  });
  const subnetNodeId = subnetId === undefined ? undefined : await nodeId(ctx, SUBNET, subnetArn(ctx, subnetId));
  const networkId = vpcId === undefined ? undefined : await nodeId(ctx, VPC, vpcArn(ctx, vpcId));
  const resource = await buildNode(ctx.node, {
    type: NAT_GATEWAY,
    nativeId: natGatewayArn(ctx, gatewayId),
    name: displayName(tags, gatewayId),
    akas: [gatewayId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    exposure: publicIps.length > 0 ? 'public' : 'internal',
    tags,
    network: { publicIps, privateIps },
    ...(subnetNodeId === undefined && networkId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetNodeId === undefined ? {} : { subnetId: subnetNodeId }) } }),
    raw: item,
  });
  const parent = subnetNodeId ?? networkId;
  return { resource, relationships: parent === undefined ? [] : [edge('contains', parent, resource.id)] };
};

const vpnGatewayPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const gatewayId = readString(item, 'VpnGatewayId');
  if (gatewayId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: VPN_GATEWAY,
    nativeId: vpnGatewayArn(ctx, gatewayId),
    name: displayName(tags, gatewayId),
    akas: [gatewayId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags,
    raw: item,
  });
  const parents = await Promise.all(
    readObjects(item, 'VpcAttachments')
      .flatMap((attachment) => {
        const vpcId = readString(attachment, 'VpcId');
        return vpcId === undefined ? [] : [vpcId];
      })
      .map(async (vpcId) => edge('contains', await nodeId(ctx, VPC, vpcArn(ctx, vpcId)), resource.id)),
  );
  return { resource, relationships: parents };
};

const peeringPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const peeringId = readString(item, 'VpcPeeringConnectionId');
  if (peeringId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: PEERING,
    nativeId: peeringArn(ctx, peeringId),
    name: displayName(tags, peeringId),
    akas: [peeringId],
    region: ctx.region,
    stateRaw: readString(item, 'Status.Code'),
    tags,
    raw: item,
  });
  const requester = readString(item, 'RequesterVpcInfo.VpcId');
  const accepter = readString(item, 'AccepterVpcInfo.VpcId');
  if (requester === undefined || accepter === undefined) return { resource, relationships: [] };
  const [from, to] = await Promise.all([
    nodeId(ctx, VPC, vpcArn(ctx, requester)),
    nodeId(ctx, VPC, vpcArn(ctx, accepter)),
  ]);
  return { resource, relationships: [edge('peers_with', from, to)] };
};

const transitAttachmentPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const attachmentId = readString(item, 'TransitGatewayAttachmentId');
  if (attachmentId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: TGW_ATTACHMENT,
    nativeId: transitGatewayAttachmentArn(ctx, attachmentId),
    name: displayName(tags, attachmentId),
    akas: [attachmentId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags,
    raw: item,
  });
  const resourceType = readString(item, 'ResourceType');
  const resourceRef = readString(item, 'ResourceId');
  if (resourceType !== 'vpc' || resourceRef === undefined) return { resource, relationships: [] };
  return {
    resource,
    relationships: [edge('attached_to', resource.id, await nodeId(ctx, VPC, vpcArn(ctx, resourceRef)))],
  };
};

/** One listing plus the mapper that turns each item into a {@link Piece}. */
const PASSES: readonly {
  readonly operation: string;
  readonly items: string;
  readonly map: (ctx: ScanContext, item: Json) => Promise<Piece>;
}[] = Object.freeze([
  { operation: 'ec2:DescribeVpcs', items: 'Vpcs', map: vpcPiece },
  { operation: 'ec2:DescribeSubnets', items: 'Subnets', map: subnetPiece },
  { operation: 'ec2:DescribeSecurityGroups', items: 'SecurityGroups', map: securityGroupPiece },
  { operation: 'ec2:DescribeRouteTables', items: 'RouteTables', map: routeTablePiece },
  { operation: 'ec2:DescribeInternetGateways', items: 'InternetGateways', map: internetGatewayPiece },
  { operation: 'ec2:DescribeNatGateways', items: 'NatGateways', map: natGatewayPiece },
  { operation: 'ec2:DescribeVpnGateways', items: 'VpnGateways', map: vpnGatewayPiece },
  { operation: 'ec2:DescribeVpcPeeringConnections', items: 'VpcPeeringConnections', map: peeringPiece },
  { operation: 'ec2:DescribeTransitGatewayAttachments', items: 'TransitGatewayAttachments', map: transitAttachmentPiece },
]);

/** Runs the nine networking listings; each failure is a coverage row, never a throw. */
export const scanEc2Network = async (ctx: ScanContext): Promise<ServiceBatch> => {
  const passes = await Promise.all(
    PASSES.map(async (pass) => {
      const listed = await listItems(ctx, 'ec2', pass.operation, {}, pass.items);
      const pieces = await Promise.all(listed.value.map((item) => pass.map(ctx, item)));
      return { ...assemble(pieces), coverage: listed.coverage };
    }),
  );
  return {
    resources: passes.flatMap((pass) => pass.resources),
    relationships: passes.flatMap((pass) => pass.relationships),
    coverage: passes.flatMap((pass) => pass.coverage),
  };
};
