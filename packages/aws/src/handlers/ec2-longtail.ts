// SPDX-License-Identifier: MIT

/**
 * The five EC2 listings of FR-DIS-15: network ACLs, VPC endpoints, transit
 * gateways, VPN connections and customer gateways.
 *
 * They are a separate pass rather than five more rows in `ec2-network.ts` for
 * one reason: 05-TECH-DOC.md §12.1 enumerates its actions with no service
 * wildcard, so each of these calls needed its own policy line, and keeping them
 * together keeps the policy diff and the code diff the same shape.
 *
 * The edge rules follow the existing networking ones: `VpcId` → `contains`,
 * `Associations[].SubnetId` → `attached_to`, `Groups[].GroupId` → `secured_by`.
 * A VPN connection is `attached_to` both ends it names — its customer gateway
 * and whichever of a VPN gateway or a transit gateway terminates it — so a
 * tunnel reads as one path rather than two unconnected boxes.
 */
import type { Relationship, Resource } from '@mihari/cloudmap';

import { buildNode } from '../normalize/node.js';
import { edge } from '../normalize/edge.js';
import { readObjects, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import {
  customerGatewayArn,
  networkAclArn,
  securityGroupArn,
  subnetArn,
  transitGatewayArn,
  vpcArn,
  vpcEndpointArn,
  vpnConnectionArn,
  vpnGatewayArn,
} from './refs.js';
import { listItems, nodeId } from './runtime.js';
import type { ScanContext, ServiceBatch } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const VPC = 'AWS::EC2::VPC';
const SUBNET = 'AWS::EC2::Subnet';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const NETWORK_ACL = 'AWS::EC2::NetworkAcl';
const VPC_ENDPOINT = 'AWS::EC2::VPCEndpoint';
const TRANSIT_GATEWAY = 'AWS::EC2::TransitGateway';
const VPN_CONNECTION = 'AWS::EC2::VPNConnection';
const VPN_GATEWAY = 'AWS::EC2::VPNGateway';
const CUSTOMER_GATEWAY = 'AWS::EC2::CustomerGateway';

/** A node plus the edges it contributes; the same shape `ec2-network.ts` uses. */
interface Piece {
  readonly resource?: Resource;
  readonly relationships: readonly Relationship[];
}

const empty: Piece = Object.freeze({ relationships: Object.freeze([]) });

const networkAclPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const aclId = readString(item, 'NetworkAclId');
  if (aclId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: NETWORK_ACL,
    nativeId: networkAclArn(ctx, aclId),
    name: displayName(tags, aclId),
    akas: [aclId],
    region: ctx.region,
    // The API has no lifecycle member: an ACL that is listed exists.
    state: 'available',
    tags,
    raw: item,
  });
  const vpcId = readString(item, 'VpcId');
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
    relationships: [...(parentId === undefined ? [] : [edge('contains', parentId, resource.id)]), ...attached],
  };
};

/** Every DNS name a VPC endpoint answers on, in the order the API lists them. */
const endpointDnsNames = (item: Json): readonly string[] =>
  readObjects(item, 'DnsEntries').flatMap((entry) => {
    const name = readString(entry, 'DnsName');
    return name === undefined ? [] : [name];
  });

const vpcEndpointPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const endpointId = readString(item, 'VpcEndpointId');
  if (endpointId === undefined) return empty;
  const vpcId = readString(item, 'VpcId');
  const subnets = readStrings(item, 'SubnetIds');
  const [networkId, subnetId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: VPC_ENDPOINT,
    nativeId: vpcEndpointArn(ctx, endpointId),
    name: displayName(tags, readString(item, 'ServiceName') ?? endpointId),
    akas: [endpointId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags,
    network: { dnsNames: endpointDnsNames(item) },
    // An endpoint exists precisely so the traffic does not leave the VPC.
    exposure: 'internal',
    ...(networkId === undefined && subnetId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetId === undefined ? {} : { subnetId }) } }),
    createdAt: readString(item, 'CreationTimestamp'),
    raw: item,
  });
  const parent = subnetId ?? networkId;
  const secured = await Promise.all(
    readObjects(item, 'Groups')
      .flatMap((group) => {
        const id = readString(group, 'GroupId');
        return id === undefined ? [] : [id];
      })
      .map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
  );
  const attached = await Promise.all(
    subnets.slice(1).map(async (id) => edge('attached_to', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, id)))),
  );
  return {
    resource,
    relationships: [...(parent === undefined ? [] : [edge('contains', parent, resource.id)]), ...secured, ...attached],
  };
};

const transitGatewayPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const gatewayId = readString(item, 'TransitGatewayId');
  if (gatewayId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: TRANSIT_GATEWAY,
    nativeId: readString(item, 'TransitGatewayArn') ?? transitGatewayArn(ctx, gatewayId),
    name: displayName(tags, gatewayId),
    akas: [gatewayId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags,
    exposure: 'internal',
    createdAt: readString(item, 'CreationTime'),
    raw: item,
  });
  return { resource, relationships: [] };
};

/** The two ends a VPN connection names; either may be absent. */
const vpnEnds = (item: Json): readonly { readonly type: string; readonly arn: (ctx: ScanContext, id: string) => string; readonly id: string }[] => {
  const customer = readString(item, 'CustomerGatewayId');
  const vpnGateway = readString(item, 'VpnGatewayId');
  const transit = readString(item, 'TransitGatewayId');
  return [
    ...(customer === undefined ? [] : [{ type: CUSTOMER_GATEWAY, arn: customerGatewayArn, id: customer }]),
    ...(vpnGateway === undefined ? [] : [{ type: VPN_GATEWAY, arn: vpnGatewayArn, id: vpnGateway }]),
    ...(transit === undefined ? [] : [{ type: TRANSIT_GATEWAY, arn: transitGatewayArn, id: transit }]),
  ];
};

const vpnConnectionPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const connectionId = readString(item, 'VpnConnectionId');
  if (connectionId === undefined) return empty;
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: VPN_CONNECTION,
    nativeId: vpnConnectionArn(ctx, connectionId),
    name: displayName(tags, connectionId),
    akas: [connectionId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags,
    exposure: 'internal',
    raw: item,
  });
  const relationships = await Promise.all(
    vpnEnds(item).map(async (end) => edge('attached_to', resource.id, await nodeId(ctx, end.type, end.arn(ctx, end.id)))),
  );
  return { resource, relationships };
};

const customerGatewayPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const gatewayId = readString(item, 'CustomerGatewayId');
  if (gatewayId === undefined) return empty;
  const tags = tagsOf(item);
  const address = readString(item, 'IpAddress');
  const resource = await buildNode(ctx.node, {
    type: CUSTOMER_GATEWAY,
    nativeId: customerGatewayArn(ctx, gatewayId),
    name: displayName(tags, gatewayId),
    akas: [gatewayId],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags,
    // The address is the customer's own internet-routable endpoint, which is
    // what makes this the one networking node outside the estate's perimeter.
    network: { publicIps: address === undefined ? [] : [address] },
    exposure: 'public',
    raw: item,
  });
  return { resource, relationships: [] };
};

/** One listing plus the mapper that turns each item into a {@link Piece}. */
const PASSES: readonly {
  readonly operation: string;
  readonly items: string;
  readonly map: (ctx: ScanContext, item: Json) => Promise<Piece>;
}[] = Object.freeze([
  { operation: 'ec2:DescribeNetworkAcls', items: 'NetworkAcls', map: networkAclPiece },
  { operation: 'ec2:DescribeVpcEndpoints', items: 'VpcEndpoints', map: vpcEndpointPiece },
  { operation: 'ec2:DescribeTransitGateways', items: 'TransitGateways', map: transitGatewayPiece },
  { operation: 'ec2:DescribeVpnConnections', items: 'VpnConnections', map: vpnConnectionPiece },
  { operation: 'ec2:DescribeCustomerGateways', items: 'CustomerGateways', map: customerGatewayPiece },
]);

/** Runs the five long-tail listings; each failure is a coverage row, never a throw. */
export const scanEc2LongTail = async (ctx: ScanContext): Promise<ServiceBatch> => {
  const passes = await Promise.all(
    PASSES.map(async (pass) => {
      const listed = await listItems(ctx, 'ec2', pass.operation, {}, pass.items);
      const pieces = await Promise.all(listed.value.map((item) => pass.map(ctx, item)));
      return {
        resources: pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource])),
        relationships: pieces.flatMap((piece) => piece.relationships),
        coverage: listed.coverage,
      };
    }),
  );
  return {
    resources: passes.flatMap((pass) => pass.resources),
    relationships: passes.flatMap((pass) => pass.relationships),
    coverage: passes.flatMap((pass) => pass.coverage),
  };
};
