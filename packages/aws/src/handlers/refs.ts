// SPDX-License-Identifier: MIT

/**
 * ARNs for the resources whose APIs return only a bare identifier.
 *
 * `DescribeInstances` reports `i-0abc`, not an ARN, but the wire contract says
 * the `nativeId` is the ARN — otherwise a live EC2 instance and the same
 * instance imported from a tfstate would hash to two different engine ids.
 * These builders are the bridge, and they are used both to name a node and to
 * point an edge at one.
 */
import { buildArn } from '../arn.js';
import type { NodeContext } from '../normalize/node.js';

/** The context an ARN builder needs: the account and the partition of the scan. */
export interface RefContext {
  readonly node: NodeContext;
  readonly region: string;
}

const ec2 = (ctx: RefContext, resourceType: string, id: string): string =>
  buildArn({
    partition: ctx.node.partition,
    service: 'ec2',
    region: ctx.region,
    account: ctx.node.account,
    resource: `${resourceType}/${id}`,
  });

/** `arn:…:ec2:<region>:<account>:vpc/<VpcId>`. */
export const vpcArn = (ctx: RefContext, id: string): string => ec2(ctx, 'vpc', id);

/** `arn:…:ec2:<region>:<account>:subnet/<SubnetId>`. */
export const subnetArn = (ctx: RefContext, id: string): string => ec2(ctx, 'subnet', id);

/** `arn:…:ec2:<region>:<account>:instance/<InstanceId>`. */
export const instanceArn = (ctx: RefContext, id: string): string => ec2(ctx, 'instance', id);

/** `arn:…:ec2:<region>:<account>:network-interface/<NetworkInterfaceId>`. */
export const eniArn = (ctx: RefContext, id: string): string => ec2(ctx, 'network-interface', id);

/** `arn:…:ec2:<region>:<account>:security-group/<GroupId>`. */
export const securityGroupArn = (ctx: RefContext, id: string): string => ec2(ctx, 'security-group', id);

/** `arn:…:ec2:<region>:<account>:route-table/<RouteTableId>`. */
export const routeTableArn = (ctx: RefContext, id: string): string => ec2(ctx, 'route-table', id);

/** `arn:…:ec2:<region>:<account>:internet-gateway/<InternetGatewayId>`. */
export const internetGatewayArn = (ctx: RefContext, id: string): string => ec2(ctx, 'internet-gateway', id);

/** `arn:…:ec2:<region>:<account>:natgateway/<NatGatewayId>`. */
export const natGatewayArn = (ctx: RefContext, id: string): string => ec2(ctx, 'natgateway', id);

/** `arn:…:ec2:<region>:<account>:vpn-gateway/<VpnGatewayId>`. */
export const vpnGatewayArn = (ctx: RefContext, id: string): string => ec2(ctx, 'vpn-gateway', id);

/** `arn:…:ec2:<region>:<account>:volume/<VolumeId>`. */
export const volumeArn = (ctx: RefContext, id: string): string => ec2(ctx, 'volume', id);

/** `arn:…:ec2:<region>:<account>:elastic-ip/<AllocationId>`. */
export const elasticIpArn = (ctx: RefContext, id: string): string => ec2(ctx, 'elastic-ip', id);

/** `arn:…:ec2:<region>:<account>:vpc-peering-connection/<VpcPeeringConnectionId>`. */
export const peeringArn = (ctx: RefContext, id: string): string => ec2(ctx, 'vpc-peering-connection', id);

/** `arn:…:ec2:<region>:<account>:transit-gateway-attachment/<id>`. */
export const transitGatewayAttachmentArn = (ctx: RefContext, id: string): string =>
  ec2(ctx, 'transit-gateway-attachment', id);

/** `arn:…:ec2:<region>:<account>:transit-gateway/<id>`. */
export const transitGatewayArn = (ctx: RefContext, id: string): string => ec2(ctx, 'transit-gateway', id);

/** `arn:…:ec2:<region>:<account>:network-acl/<NetworkAclId>`. */
export const networkAclArn = (ctx: RefContext, id: string): string => ec2(ctx, 'network-acl', id);

/** `arn:…:ec2:<region>:<account>:vpc-endpoint/<VpcEndpointId>`. */
export const vpcEndpointArn = (ctx: RefContext, id: string): string => ec2(ctx, 'vpc-endpoint', id);

/** `arn:…:ec2:<region>:<account>:vpn-connection/<VpnConnectionId>`. */
export const vpnConnectionArn = (ctx: RefContext, id: string): string => ec2(ctx, 'vpn-connection', id);

/** `arn:…:ec2:<region>:<account>:customer-gateway/<CustomerGatewayId>`. */
export const customerGatewayArn = (ctx: RefContext, id: string): string => ec2(ctx, 'customer-gateway', id);

/** `arn:…:redshift:<region>:<account>:cluster:<ClusterIdentifier>` — `DescribeClusters` returns no ARN. */
export const redshiftClusterArn = (ctx: RefContext, id: string): string =>
  buildArn({
    partition: ctx.node.partition,
    service: 'redshift',
    region: ctx.region,
    account: ctx.node.account,
    resource: `cluster:${id}`,
  });

/** `arn:…:directconnect:<region>:<account>:dxcon/<connectionId>` — `DescribeConnections` returns no ARN. */
export const dxConnectionArn = (ctx: RefContext, id: string): string =>
  buildArn({
    partition: ctx.node.partition,
    service: 'directconnect',
    region: ctx.region,
    account: ctx.node.account,
    resource: `dxcon/${id}`,
  });

/** `arn:…:autoscaling:<region>:<account>:autoScalingGroup:*:autoScalingGroupName/<name>` — the API returns it, this is the fallback. */
export const autoScalingGroupArn = (ctx: RefContext, name: string): string =>
  buildArn({
    partition: ctx.node.partition,
    service: 'autoscaling',
    region: ctx.region,
    account: ctx.node.account,
    resource: `autoScalingGroup:*:autoScalingGroupName/${name}`,
  });

/** `arn:…:s3:::<bucket>` — buckets are global and carry neither region nor account. */
export const bucketArn = (ctx: RefContext, name: string): string =>
  buildArn({ partition: ctx.node.partition, service: 's3', resource: name });

/** `arn:…:apigateway:<region>::/restapis/<id>` — the API Gateway control-plane ARN shape. */
export const restApiArn = (ctx: RefContext, id: string): string =>
  buildArn({ partition: ctx.node.partition, service: 'apigateway', region: ctx.region, resource: `/restapis/${id}` });

/** `arn:…:apigateway:<region>::/apis/<id>` — the HTTP/WebSocket API shape. */
export const apiArn = (ctx: RefContext, id: string): string =>
  buildArn({ partition: ctx.node.partition, service: 'apigateway', region: ctx.region, resource: `/apis/${id}` });

/** `arn:…:apigateway:<region>::/domainnames/<name>`. */
export const domainNameArn = (ctx: RefContext, name: string): string =>
  buildArn({ partition: ctx.node.partition, service: 'apigateway', region: ctx.region, resource: `/domainnames/${name}` });

/** `arn:…:route53:::hostedzone/<id>` — the zone id is returned as `/hostedzone/<id>`. */
export const hostedZoneArn = (ctx: RefContext, id: string): string =>
  buildArn({ partition: ctx.node.partition, service: 'route53', resource: `hostedzone/${bareZoneId(id)}` });

/** `Z123` from `/hostedzone/Z123`. */
export const bareZoneId = (id: string): string => id.replace(/^\/hostedzone\//, '');

/** Synthetic `nativeId` of the account node. */
export const accountNativeId = (ctx: RefContext): string =>
  buildArn({ partition: ctx.node.partition, service: 'organizations', account: ctx.node.account, resource: `account/${ctx.node.account}` });

/** Synthetic `nativeId` of a region node; `cm::Region` has no AWS ARN. */
export const regionNativeId = (ctx: RefContext, region: string): string => `cm:aws:${ctx.node.account}:region/${region}`;
