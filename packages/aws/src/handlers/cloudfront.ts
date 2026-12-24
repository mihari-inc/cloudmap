// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * CloudFront distributions.
 *
 * §7.1 routes a distribution to whatever its origins name — a bucket's DNS
 * name, a load balancer's `DNSName`, an API Gateway endpoint. None of those is
 * an ARN, so the edges are emitted as pending and resolved against the scan's
 * alias index once every handler has run.
 */
import { buildNode } from '../normalize/node.js';
import { readObjects, readString, readStrings, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { getOne, listItems, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const DISTRIBUTION = 'AWS::CloudFront::Distribution';

const distributionPiece = async (ctx: ScanContext, summary: Json) => {
  const id = readString(summary, 'Id');
  const arn = readString(summary, 'ARN');
  if (id === undefined || arn === undefined) return { coverage: [] };
  const [detail, tagged] = await Promise.all([
    getOne(ctx, 'cloudfront', 'cloudfront:GetDistribution', { Id: id }),
    listItems(ctx, 'cloudfront', 'cloudfront:ListTagsForResource', { Resource: arn }, 'Tags.Items'),
  ]);
  const config = readWrapped(detail.value, 'Distribution.DistributionConfig');
  const item: Json = Object.keys(config).length === 0 ? summary : { ...summary, ...config };
  const domainName = readString(summary, 'DomainName');
  const aliases = readStrings(summary, 'Aliases.Items');
  const tags = tagsOf({ Tags: tagged.value });
  const resource = await buildNode(ctx.node, {
    type: DISTRIBUTION,
    nativeId: arn,
    name: displayName(tags, domainName ?? id),
    akas: [id, ...(domainName === undefined ? [] : [domainName]), ...aliases],
    stateRaw: readString(summary, 'Status'),
    tags,
    network: { dnsNames: [...(domainName === undefined ? [] : [domainName]), ...aliases] },
    exposure: 'public',
    raw: item,
  });
  const origins = [...readObjects(summary, 'Origins.Items'), ...readObjects(item, 'Origins.Items')];
  const pending: readonly PendingEdge[] = Array.from(
    new Set(
      origins.flatMap((origin) => {
        const host = readString(origin, 'DomainName');
        return host === undefined ? [] : [host];
      }),
    ),
  ).map((host) => ({ type: 'routes_to' as const, from: resource.id, toAka: host }));
  return { resource, pending, coverage: [...detail.coverage, ...tagged.coverage] };
};

/** CloudFront distributions: a global service, listed once per scan. */
export const cloudFrontHandler: ServiceHandler = Object.freeze({
  service: 'cloudfront' as const,
  scope: 'global' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'cloudfront', 'cloudfront:ListDistributions', {}, 'DistributionList.Items');
    const pieces = await Promise.all(listed.value.map((item) => distributionPiece(ctx, item)));
    const resources = pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource]));
    return {
      resources,
      relationships: [],
      pending: pieces.flatMap((piece) => piece.pending ?? []),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'cloudfront', resources.length)],
    };
  },
});
