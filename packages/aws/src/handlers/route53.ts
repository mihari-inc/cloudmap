// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * Route 53 hosted zones and their record sets.
 *
 * §7.1 routes a record to whatever its `AliasTarget.DNSName` or its
 * `ResourceRecords[].Value` names, matched on `akas.dnsNames | publicIps`. Those
 * targets are names, not ARNs, so the edges are pending until the whole scan is
 * indexed. Only records that can point at infrastructure (A, AAAA, CNAME and
 * alias records) produce a node; a TXT or MX record would only add noise.
 */
import { buildNode } from '../normalize/node.js';
import { readObjects, readString } from '../read.js';
import type { Json } from '../read.js';
import { bareZoneId, hostedZoneArn } from './refs.js';
import { edge } from '../normalize/edge.js';
import { getOne, listItems, nodeId, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { tagsOf } from './tags.js';

const ZONE = 'AWS::Route53::HostedZone';
const RECORD = 'AWS::Route53::RecordSet';

/** Record types that can name a resource of the estate. */
const ROUTABLE_TYPES: ReadonlySet<string> = new Set(['A', 'AAAA', 'CNAME']);

const trimDot = (value: string): string => (value.endsWith('.') ? value.slice(0, -1) : value);

const recordPiece = async (ctx: ScanContext, zoneId: string, zoneNodeId: string, item: Json) => {
  const name = readString(item, 'Name');
  const type = readString(item, 'Type');
  if (name === undefined || type === undefined || !ROUTABLE_TYPES.has(type)) return undefined;
  const alias = readString(item, 'AliasTarget.DNSName');
  const values = readObjects(item, 'ResourceRecords').flatMap((record) => {
    const value = readString(record, 'Value');
    return value === undefined ? [] : [value];
  });
  const identifier = readString(item, 'SetIdentifier');
  const nativeId = `${hostedZoneArn(ctx, zoneId)}/recordset/${trimDot(name)}/${type}${identifier === undefined ? '' : `/${identifier}`}`;
  const resource = await buildNode(ctx.node, {
    type: RECORD,
    nativeId,
    name: trimDot(name),
    akas: [trimDot(name)],
    state: 'available',
    tags: {},
    network: { dnsNames: [trimDot(name)] },
    exposure: 'public',
    raw: item,
  });
  const targets = [...(alias === undefined ? [] : [alias]), ...values];
  const pending: readonly PendingEdge[] = targets.map((target) => ({
    type: 'routes_to' as const,
    from: resource.id,
    toAka: trimDot(target),
  }));
  return { resource, relationships: [edge('contains', zoneNodeId, resource.id)], pending };
};

const zonePiece = async (ctx: ScanContext, item: Json) => {
  const rawId = readString(item, 'Id');
  const name = readString(item, 'Name');
  if (rawId === undefined || name === undefined) return { coverage: [] };
  const zoneId = bareZoneId(rawId);
  const arn = hostedZoneArn(ctx, zoneId);
  const [detail, tagged] = await Promise.all([
    getOne(ctx, 'route53', 'route53:GetHostedZone', { Id: zoneId }),
    getOne(ctx, 'route53', 'route53:ListTagsForResource', { ResourceType: 'hostedzone', ResourceId: zoneId }),
  ]);
  const tags = tagsOf({ Tags: readObjects(tagged.value, 'ResourceTagSet.Tags') });
  const resource = await buildNode(ctx.node, {
    type: ZONE,
    nativeId: arn,
    name: trimDot(name),
    akas: [zoneId, trimDot(name)],
    state: 'available',
    tags,
    exposure: readString(item, 'Config.PrivateZone') === 'true' ? 'internal' : 'public',
    raw: item,
  });
  const records = await listItems(ctx, 'route53', 'route53:ListResourceRecordSets', { HostedZoneId: zoneId }, 'ResourceRecordSets');
  const pieces = (await Promise.all(records.value.map((record) => recordPiece(ctx, zoneId, resource.id, record)))).filter(
    (piece): piece is NonNullable<typeof piece> => piece !== undefined,
  );
  const associated = await Promise.all(
    readObjects(detail.value, 'VPCs').flatMap((vpc) => {
      const vpcId = readString(vpc, 'VPCId');
      const region = readString(vpc, 'VPCRegion') ?? ctx.region;
      return vpcId === undefined
        ? []
        : [
            nodeId(ctx, 'AWS::EC2::VPC', `arn:${ctx.node.partition}:ec2:${region}:${ctx.node.account}:vpc/${vpcId}`).then((to) =>
              edge('attached_to', resource.id, to),
            ),
          ];
    }),
  );
  return {
    resource,
    records: pieces.map((piece) => piece.resource),
    relationships: [...pieces.flatMap((piece) => piece.relationships), ...associated],
    pending: pieces.flatMap((piece) => piece.pending),
    coverage: [...detail.coverage, ...tagged.coverage, ...records.coverage],
  };
};

/** Hosted zones and their routable records: a global service. */
export const route53Handler: ServiceHandler = Object.freeze({
  service: 'route53' as const,
  scope: 'global' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'route53', 'route53:ListHostedZones', {}, 'HostedZones');
    const pieces = await Promise.all(listed.value.map((item) => zonePiece(ctx, item)));
    const resources = pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource, ...(piece.records ?? [])]));
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships ?? []),
      pending: pieces.flatMap((piece) => piece.pending ?? []),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'route53', resources.length)],
    };
  },
});
