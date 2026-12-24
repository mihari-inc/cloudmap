// SPDX-License-Identifier: MIT

/**
 * FSx file systems — Windows File Server, Lustre, ONTAP and OpenZFS alike.
 *
 * One listing covers all four: the describe response already carries the VPC,
 * the subnets, the DNS name, the capacity and the tags, so nothing else is
 * asked for. The per-type configuration blocks (`WindowsConfiguration`,
 * `LustreConfiguration`, …) are not allowlisted into `raw`: they carry Active
 * Directory and audit-log settings the map has no use for.
 */
import type { Relationship } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import { subnetArn, vpcArn } from './refs.js';
import { listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const FILE_SYSTEM = 'AWS::FSx::FileSystem';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

const fileSystemPiece = async (ctx: ScanContext, item: Json) => {
  const fileSystemId = readString(item, 'FileSystemId');
  if (fileSystemId === undefined) return undefined;
  const arn = readString(item, 'ResourceARN');
  if (arn === undefined) return undefined;
  const subnets = readStrings(item, 'SubnetIds');
  const vpcId = readString(item, 'VpcId');
  const [networkId, subnetId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const tags = tagsOf(item);
  const dnsName = readString(item, 'DNSName');
  const resource = await buildNode(ctx.node, {
    type: FILE_SYSTEM,
    nativeId: arn,
    name: displayName(tags, fileSystemId),
    akas: [fileSystemId],
    region: ctx.region,
    stateRaw: readString(item, 'Lifecycle'),
    tags,
    network: { dnsNames: dnsName === undefined ? [] : [dnsName] },
    exposure: 'internal',
    size: { storageGb: readNumber(item, 'StorageCapacity') },
    ...(networkId === undefined && subnetId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetId === undefined ? {} : { subnetId }) } }),
    createdAt: readString(item, 'CreationTime'),
    raw: item,
  });
  const relationships: readonly Relationship[] = [
    ...(subnetId === undefined ? [] : [edge('contains', subnetId, resource.id)]),
    ...(await Promise.all(
      subnets.slice(1).map(async (id) => edge('attached_to', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, id)))),
    )),
  ];
  return { resource, relationships };
};

/** FSx file systems, once per region. */
export const fsxHandler: ServiceHandler = Object.freeze({
  service: 'fsx' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'fsx', 'fsx:DescribeFileSystems', {}, 'FileSystems');
    const pieces = (await Promise.all(listed.value.map((item) => fileSystemPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [...listed.coverage, okRow(ctx, 'fsx', resources.length)],
    };
  },
});
