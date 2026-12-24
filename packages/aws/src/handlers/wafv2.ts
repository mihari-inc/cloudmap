// SPDX-License-Identifier: MIT

/**
 * WAFv2 Web ACLs.
 *
 * Only the `REGIONAL` scope is listed. The `CLOUDFRONT` scope is not a second
 * region of the same API: it is served from `us-east-1` alone, and a regional
 * handler that asked for it would read the same global ACLs once per region and
 * emit them N times. CloudFront's own ACL is already on the map through the
 * distribution's `WebACLId`.
 *
 * The association is an edge, not a member: `ListResourcesForWebACL` returns the
 * ARNs of the load balancers, API Gateway stages and AppSync APIs the ACL is in
 * front of, which are handled by other services and may be in another region's
 * batch. They are therefore emitted as {@link PendingEdge}s and resolved against
 * the whole scan, with the protected resource as the `from` end: the contract of
 * `secured_by` is "subject is secured by protector".
 */
import { buildNode } from '../normalize/node.js';
import { readString, readStrings, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { getOne, indexedTags, listItems, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const WEB_ACL = 'AWS::WAFv2::WebACL';

/** The only scope a regional handler may ask for; see the file header. */
const REGIONAL_SCOPE = 'REGIONAL';

const aclPiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'ARN');
  const name = readString(item, 'Name');
  const id = readString(item, 'Id');
  if (arn === undefined || name === undefined || id === undefined) return undefined;
  const [described, associated] = await Promise.all([
    getOne(ctx, 'wafv2', 'wafv2:GetWebACL', { Name: name, Id: id, Scope: REGIONAL_SCOPE }),
    getOne(ctx, 'wafv2', 'wafv2:ListResourcesForWebACL', { WebACLArn: arn, Scope: REGIONAL_SCOPE }),
  ]);
  const detail = readWrapped(described.value, 'WebACL');
  const tags = indexedTags(ctx, arn);
  const resource = await buildNode(ctx.node, {
    type: WEB_ACL,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name, id],
    region: ctx.region,
    // The API has no lifecycle member: an ACL that is listed exists.
    state: 'available',
    tags,
    exposure: 'internal',
    raw: { ...item, ...detail },
  });
  const pending: readonly PendingEdge[] = readStrings(associated.value, 'ResourceArns').map((target) => ({
    type: 'secured_by' as const,
    from: resource.id,
    toAka: target,
    reverse: true,
  }));
  return { resource, pending, coverage: [...described.coverage, ...associated.coverage] };
};

/** Regional Web ACLs, once per region. */
export const wafv2Handler: ServiceHandler = Object.freeze({
  service: 'wafv2' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'wafv2', 'wafv2:ListWebACLs', { Scope: REGIONAL_SCOPE }, 'WebACLs');
    const pieces = (await Promise.all(listed.value.map((item) => aclPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: [],
      pending: pieces.flatMap((piece) => piece.pending),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'wafv2', resources.length)],
    };
  },
});
