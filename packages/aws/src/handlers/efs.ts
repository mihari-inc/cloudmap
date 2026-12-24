// SPDX-License-Identifier: MIT

/**
 * Elastic File System.
 *
 * A mount target is not a node of its own — 03-ARCHITECTURE.md §6.1 has no row
 * for one, exactly as it has none for an RDS subnet group. It is read for the
 * placement and the addresses it implies: the file system sits in the subnet of
 * its first mount target, is attached to every other one, and carries each
 * target's address as a private IP, which is how an NFS client names it.
 *
 * The mount targets' security groups are deliberately not read:
 * `elasticfilesystem:DescribeMountTargetSecurityGroups` would be one more IAM
 * action and one more call per target for an edge the subnet already implies.
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readString } from '../read.js';
import type { Json } from '../read.js';
import { subnetArn, vpcArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const FILE_SYSTEM = 'AWS::EFS::FileSystem';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

const BYTES_PER_GB = 1024 ** 3;

const bytesToGb = (bytes: number | undefined): number | undefined =>
  bytes === undefined ? undefined : bytes / BYTES_PER_GB;

/** What the mount targets of one file system say about where it lives. */
interface Placement {
  readonly subnets: readonly string[];
  readonly addresses: readonly string[];
  readonly vpcId: string | undefined;
  readonly zone: string | undefined;
}

const placementOf = (targets: readonly Json[]): Placement => ({
  subnets: targets.flatMap((target) => {
    const id = readString(target, 'SubnetId');
    return id === undefined ? [] : [id];
  }),
  addresses: targets.flatMap((target) => {
    const address = readString(target, 'IpAddress');
    return address === undefined ? [] : [address];
  }),
  vpcId: targets.flatMap((target) => {
    const id = readString(target, 'VpcId');
    return id === undefined ? [] : [id];
  })[0],
  zone: targets.length === 1 ? readString(targets[0] as Json, 'AvailabilityZoneName') : undefined,
});

const fileSystemPiece = async (ctx: ScanContext, item: Json) => {
  const fileSystemId = readString(item, 'FileSystemId');
  if (fileSystemId === undefined) return undefined;
  const arn = readString(item, 'FileSystemArn');
  if (arn === undefined) return undefined;
  const targets = await listItems(ctx, 'efs', 'efs:DescribeMountTargets', { FileSystemId: fileSystemId }, 'MountTargets');
  const placement = placementOf(targets.value);
  const [networkId, subnetId] = await Promise.all([
    placement.vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, placement.vpcId)),
    placement.subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, placement.subnets[0])),
  ]);
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: FILE_SYSTEM,
    nativeId: arn,
    name: displayName(tags, readString(item, 'Name') ?? fileSystemId),
    akas: [fileSystemId],
    region: ctx.region,
    ...(placement.zone === undefined ? {} : { zone: placement.zone }),
    stateRaw: readString(item, 'LifeCycleState'),
    tags,
    network: {
      privateIps: placement.addresses,
      dnsNames: [`${fileSystemId}.efs.${ctx.region}.amazonaws.com`],
    },
    exposure: 'internal',
    size: { storageGb: bytesToGb(readNumber(item, 'SizeInBytes.Value')) },
    ...(networkId === undefined && subnetId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetId === undefined ? {} : { subnetId }) } }),
    createdAt: readString(item, 'CreationTime'),
    raw: item,
  });
  const relationships: readonly Relationship[] = [
    ...(subnetId === undefined ? [] : [edge('contains', subnetId, resource.id)]),
    ...(await Promise.all(
      placement.subnets.slice(1).map(async (id) => edge('attached_to', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, id)))),
    )),
  ];
  return { resource, relationships, coverage: targets.coverage };
};

/** EFS file systems, once per region. */
export const efsHandler: ServiceHandler = Object.freeze({
  service: 'efs' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'efs', 'efs:DescribeFileSystems', {}, 'FileSystems');
    const pieces = (await Promise.all(listed.value.map((item) => fileSystemPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'efs', resources.length)],
    };
  },
});
