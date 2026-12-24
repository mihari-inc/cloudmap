// SPDX-License-Identifier: MIT

/**
 * ACM certificates.
 *
 * `DescribeCertificate` returns metadata only — domain, validity window, status,
 * and `InUseBy`. It never returns key material: `acm:GetCertificate` and
 * `acm:ExportCertificate` are absent from the catalogue, so the policy cannot
 * grant them.
 *
 * `InUseBy` is the reason this handler is worth its two actions. It names the
 * load balancers, CloudFront distributions and API Gateway domains the
 * certificate terminates TLS for, which is an edge no other API reports from
 * this side. Those ARNs belong to other handlers and possibly other regions, so
 * they are {@link PendingEdge}s resolved against the whole scan, with the user
 * of the certificate as the `from` end of `secured_by`.
 *
 * A certificate is named by its domain rather than by a tag: a `Name` tag on a
 * certificate is rare, and the domain is what an operator recognises.
 */
import { buildNode } from '../normalize/node.js';
import { readString, readStrings, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { getOne, indexedTags, listItems, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const CERTIFICATE = 'AWS::CertificateManager::Certificate';

/** `ISSUED` is the only status that means the certificate is serving traffic. */
const ISSUED = 'ISSUED';

const certificatePiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'CertificateArn');
  if (arn === undefined) return undefined;
  const described = await getOne(ctx, 'acm', 'acm:DescribeCertificate', { CertificateArn: arn });
  const detail = readWrapped(described.value, 'Certificate');
  const domain = readString(detail, 'DomainName') ?? readString(item, 'DomainName');
  const alternatives = readStrings(detail, 'SubjectAlternativeNames');
  const status = readString(detail, 'Status') ?? readString(item, 'Status');
  const tags = indexedTags(ctx, arn);
  const resource = await buildNode(ctx.node, {
    type: CERTIFICATE,
    nativeId: arn,
    name: displayName(tags, domain ?? arn),
    akas: [...(domain === undefined ? [] : [domain]), ...alternatives],
    region: ctx.region,
    state: status === ISSUED ? 'available' : 'pending',
    stateRaw: status,
    tags,
    exposure: 'internal',
    createdAt: readString(detail, 'CreatedAt'),
    raw: { ...item, ...detail },
  });
  const pending: readonly PendingEdge[] = readStrings(detail, 'InUseBy').map((user) => ({
    type: 'secured_by' as const,
    from: resource.id,
    toAka: user,
    reverse: true,
  }));
  return { resource, pending, coverage: described.coverage };
};

/** ACM certificates, once per region. */
export const acmHandler: ServiceHandler = Object.freeze({
  service: 'acm' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'acm', 'acm:ListCertificates', {}, 'CertificateSummaryList');
    const pieces = (await Promise.all(listed.value.map((item) => certificatePiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: [],
      pending: pieces.flatMap((piece) => piece.pending),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'acm', resources.length)],
    };
  },
});
