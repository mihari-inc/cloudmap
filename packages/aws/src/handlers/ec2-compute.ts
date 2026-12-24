// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * EC2 compute: instances, network interfaces, volumes and Elastic IPs, plus the
 * availability-zone probe.
 *
 * The `akas` of an instance carry its instance id and its private and public
 * addresses, which is what lets a Kubernetes node (`spec.providerID`
 * `aws:///eu-west-1a/i-…`), a load-balancer target and a telemetry `host.id`
 * all resolve to the same engine node.
 *
 * `ec2:DescribeAvailabilityZones` produces no node: it is the region's
 * reachability probe and the source of the zone list reported in coverage.
 */
import type { Relationship, Resource } from '@mihari/cloudmap';

import { buildNode } from '../normalize/node.js';
import { edge } from '../normalize/edge.js';
import { readNumber, readObjects, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import { elasticIpArn, eniArn, instanceArn, securityGroupArn, subnetArn, volumeArn, vpcArn } from './refs.js';
import { listItems, nodeId } from './runtime.js';
import type { ScanContext, ServiceBatch } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const INSTANCE = 'AWS::EC2::Instance';
const ENI = 'AWS::EC2::NetworkInterface';
const VOLUME = 'AWS::EC2::Volume';
const EIP = 'AWS::EC2::EIP';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

interface Piece {
  readonly resource?: Resource;
  readonly relationships: readonly Relationship[];
}

const empty: Piece = Object.freeze({ relationships: Object.freeze([]) });

const securedBy = async (ctx: ScanContext, fromId: string, groupIds: readonly string[]): Promise<readonly Relationship[]> =>
  Promise.all(
    Array.from(new Set(groupIds)).map(async (groupId) =>
      edge('secured_by', fromId, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, groupId))),
    ),
  );

const groupIdsOf = (item: Json, paths: readonly string[]): readonly string[] =>
  paths.flatMap((path) => readObjects(item, path).flatMap((group) => {
    const id = readString(group, 'GroupId');
    return id === undefined ? [] : [id];
  }));

const cpuOf = (item: Json): Resource['size'] => {
  const cores = readNumber(item, 'CpuOptions.CoreCount');
  const threads = readNumber(item, 'CpuOptions.ThreadsPerCore');
  return cores === undefined || threads === undefined ? undefined : { cpu: cores * threads };
};

/** Every address and name another system may know this instance by. */
const instanceAkas = (item: Json, zone: string | undefined, region: string, instanceId: string): readonly string[] => [
  instanceId,
  // The form a Kubernetes `Node.spec.providerID` uses, so the two snapshots meet.
  `aws:///${zone ?? region}/${instanceId}`,
  ...readObjects(item, 'NetworkInterfaces').flatMap((eni) => {
    const id = readString(eni, 'NetworkInterfaceId');
    return id === undefined ? [] : [id];
  }),
];

const instanceNetwork = (item: Json): { readonly privateIps: readonly string[]; readonly publicIps: readonly string[]; readonly dnsNames: readonly string[] } => {
  const publicIp = readString(item, 'PublicIpAddress');
  return {
    privateIps: [
      ...(readString(item, 'PrivateIpAddress') === undefined ? [] : [readString(item, 'PrivateIpAddress') as string]),
      ...readObjects(item, 'NetworkInterfaces').flatMap((eni) => {
        const ip = readString(eni, 'PrivateIpAddress');
        return ip === undefined ? [] : [ip];
      }),
    ],
    publicIps: publicIp === undefined ? [] : [publicIp],
    dnsNames: [readString(item, 'PrivateDnsName'), readString(item, 'PublicDnsName')].filter(
      (value): value is string => value !== undefined,
    ),
  };
};

const instancePiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const instanceId = readString(item, 'InstanceId');
  if (instanceId === undefined) return empty;
  const tags = tagsOf(item);
  const subnetId = readString(item, 'SubnetId');
  const vpcId = readString(item, 'VpcId');
  const zone = readString(item, 'Placement.AvailabilityZone');
  const publicIp = readString(item, 'PublicIpAddress');
  const [networkId, subnetNodeId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnetId === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnetId)),
  ]);
  const size = cpuOf(item);
  const resource = await buildNode(ctx.node, {
    type: INSTANCE,
    nativeId: instanceArn(ctx, instanceId),
    name: displayName(tags, instanceId),
    akas: instanceAkas(item, zone, ctx.region, instanceId),
    region: ctx.region,
    ...(zone === undefined ? {} : { zone }),
    stateRaw: readString(item, 'State.Name'),
    tags,
    network: instanceNetwork(item),
    exposure: publicIp === undefined ? 'internal' : 'public',
    ...(size === undefined ? {} : { size }),
    ...(networkId === undefined && subnetNodeId === undefined
      ? {}
      : {
          placement: {
            ...(networkId === undefined ? {} : { networkId }),
            ...(subnetNodeId === undefined ? {} : { subnetId: subnetNodeId }),
            ...(zone === undefined ? {} : { zone }),
          },
        }),
    raw: item,
  });
  const parent = subnetNodeId ?? networkId;
  return {
    resource,
    relationships: [
      ...(parent === undefined ? [] : [edge('contains', parent, resource.id)]),
      ...(await securedBy(ctx, resource.id, groupIdsOf(item, ['SecurityGroups', 'NetworkInterfaces.0.Groups']))),
    ],
  };
};

const eniPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const eniId = readString(item, 'NetworkInterfaceId');
  if (eniId === undefined) return empty;
  const subnetId = readString(item, 'SubnetId');
  const vpcId = readString(item, 'VpcId');
  const publicIp = readString(item, 'Association.PublicIp');
  const attachedInstance = readString(item, 'Attachment.InstanceId');
  const [networkId, subnetNodeId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnetId === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnetId)),
  ]);
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: ENI,
    nativeId: eniArn(ctx, eniId),
    name: displayName(tags, eniId),
    akas: [eniId],
    region: ctx.region,
    ...(readString(item, 'AvailabilityZone') === undefined ? {} : { zone: readString(item, 'AvailabilityZone') as string }),
    stateRaw: readString(item, 'Status'),
    tags,
    network: {
      privateIps: [
        ...(readString(item, 'PrivateIpAddress') === undefined ? [] : [readString(item, 'PrivateIpAddress') as string]),
        ...readObjects(item, 'PrivateIpAddresses').flatMap((entry) => {
          const ip = readString(entry, 'PrivateIpAddress');
          return ip === undefined ? [] : [ip];
        }),
      ],
      publicIps: publicIp === undefined ? [] : [publicIp],
      dnsNames: [readString(item, 'PrivateDnsName')].filter((value): value is string => value !== undefined),
    },
    exposure: publicIp === undefined ? 'internal' : 'public',
    ...(networkId === undefined && subnetNodeId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetNodeId === undefined ? {} : { subnetId: subnetNodeId }) } }),
    raw: item,
  });
  const parent = subnetNodeId ?? networkId;
  return {
    resource,
    relationships: [
      ...(parent === undefined ? [] : [edge('contains', parent, resource.id)]),
      ...(attachedInstance === undefined
        ? []
        : [edge('attached_to', resource.id, await nodeId(ctx, INSTANCE, instanceArn(ctx, attachedInstance)))]),
      ...(await securedBy(ctx, resource.id, groupIdsOf(item, ['Groups']))),
    ],
  };
};

const volumePiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const volumeId = readString(item, 'VolumeId');
  if (volumeId === undefined) return empty;
  const tags = tagsOf(item);
  const storageGb = readNumber(item, 'Size');
  const zone = readString(item, 'AvailabilityZone');
  const resource = await buildNode(ctx.node, {
    type: VOLUME,
    nativeId: volumeArn(ctx, volumeId),
    name: displayName(tags, volumeId),
    akas: [volumeId],
    region: ctx.region,
    ...(zone === undefined ? {} : { zone }),
    stateRaw: readString(item, 'State'),
    tags,
    exposure: 'none',
    ...(storageGb === undefined ? {} : { size: { storageGb } }),
    raw: item,
  });
  const attachments = await Promise.all(
    readObjects(item, 'Attachments')
      .flatMap((attachment) => {
        const instanceId = readString(attachment, 'InstanceId');
        return instanceId === undefined ? [] : [instanceId];
      })
      .map(async (instanceId) => edge('attached_to', resource.id, await nodeId(ctx, INSTANCE, instanceArn(ctx, instanceId)))),
  );
  return { resource, relationships: attachments };
};

const addressPiece = async (ctx: ScanContext, item: Json): Promise<Piece> => {
  const publicIp = readString(item, 'PublicIp');
  const allocationId = readString(item, 'AllocationId');
  const key = allocationId ?? publicIp;
  if (key === undefined) return empty;
  const tags = tagsOf(item);
  const privateIp = readString(item, 'PrivateIpAddress');
  const resource = await buildNode(ctx.node, {
    type: EIP,
    nativeId: elasticIpArn(ctx, key),
    name: displayName(tags, publicIp ?? key),
    akas: [key, ...(publicIp === undefined ? [] : [publicIp])],
    region: ctx.region,
    state: 'available',
    tags,
    network: {
      publicIps: publicIp === undefined ? [] : [publicIp],
      privateIps: privateIp === undefined ? [] : [privateIp],
    },
    exposure: 'public',
    raw: item,
  });
  const instanceId = readString(item, 'InstanceId');
  const attachedEni = readString(item, 'NetworkInterfaceId');
  const target =
    instanceId !== undefined
      ? await nodeId(ctx, INSTANCE, instanceArn(ctx, instanceId))
      : attachedEni === undefined
        ? undefined
        : await nodeId(ctx, ENI, eniArn(ctx, attachedEni));
  return { resource, relationships: target === undefined ? [] : [edge('attached_to', resource.id, target)] };
};

const PASSES: readonly {
  readonly operation: string;
  readonly items: string;
  readonly map: (ctx: ScanContext, item: Json) => Promise<Piece>;
}[] = Object.freeze([
  { operation: 'ec2:DescribeNetworkInterfaces', items: 'NetworkInterfaces', map: eniPiece },
  { operation: 'ec2:DescribeVolumes', items: 'Volumes', map: volumePiece },
  { operation: 'ec2:DescribeAddresses', items: 'Addresses', map: addressPiece },
]);

/** Instances live under `Reservations[].Instances[]`, so they need their own flattening pass. */
const scanInstances = async (ctx: ScanContext): Promise<ServiceBatch> => {
  const listed = await listItems(ctx, 'ec2', 'ec2:DescribeInstances', {}, 'Reservations');
  const instances = listed.value.flatMap((reservation) => readObjects(reservation, 'Instances'));
  const pieces = await Promise.all(instances.map((item) => instancePiece(ctx, item)));
  return {
    resources: pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource])),
    relationships: pieces.flatMap((piece) => piece.relationships),
    coverage: listed.coverage,
  };
};

/** Zone names of the region; no node, but the call proves the region answers. */
export const scanAvailabilityZones = async (ctx: ScanContext): Promise<readonly string[]> => {
  const listed = await listItems(ctx, 'ec2', 'ec2:DescribeAvailabilityZones', {}, 'AvailabilityZones');
  return readStrings({ zones: listed.value.map((zone) => readString(zone, 'ZoneName') ?? '') }, 'zones');
};

/** Runs the four compute listings plus the zone probe. */
export const scanEc2Compute = async (ctx: ScanContext): Promise<ServiceBatch> => {
  const [instances, ...rest] = await Promise.all([
    scanInstances(ctx),
    ...PASSES.map(async (pass) => {
      const listed = await listItems(ctx, 'ec2', pass.operation, {}, pass.items);
      const pieces = await Promise.all(listed.value.map((item) => pass.map(ctx, item)));
      return {
        resources: pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource])),
        relationships: pieces.flatMap((piece) => piece.relationships),
        coverage: listed.coverage,
      };
    }),
  ]);
  const batches = [instances, ...rest];
  return {
    resources: batches.flatMap((batch) => batch.resources),
    relationships: batches.flatMap((batch) => batch.relationships),
    coverage: batches.flatMap((batch) => batch.coverage),
  };
};
