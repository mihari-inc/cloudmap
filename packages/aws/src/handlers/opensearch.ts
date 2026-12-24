// SPDX-License-Identifier: MIT

/**
 * OpenSearch Service domains.
 *
 * `ListDomainNames` returns names only, so the domains are described in batches
 * of five — the ceiling `DescribeDomains` imposes on its `DomainNames` member.
 * Nothing is described when nothing is listed, so an account without a domain
 * costs exactly one call.
 *
 * The exposure rule is the one fact the map must get right here: a domain with
 * `VPCOptions` is reachable only inside the VPC, a domain without them has a
 * public endpoint whatever its access policy says. `AccessPolicies` is a
 * document, not a placement, and is not used to soften that.
 */
import type { Relationship } from '@mihari/cloudmap';
import type { State } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readBoolean, readNumber, readObject, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import { securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { indexedTags, listItems, nodeId, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const DOMAIN = 'AWS::OpenSearchService::Domain';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

/** `DescribeDomains` accepts at most five names per request. */
const DESCRIBE_BATCH = 5;

const chunk = <T>(items: readonly T[], size: number): readonly (readonly T[])[] =>
  items.length === 0 ? [] : [items.slice(0, size), ...chunk(items.slice(size), size)];

/**
 * The domain lifecycle, which the API expresses as three booleans rather than a
 * status string: `Deleted` wins, then `Processing` (a configuration change is
 * rolling), then `Created`.
 */
const domainState = (item: Json): State => {
  if (readBoolean(item, 'Deleted') === true) return 'terminated';
  if (readBoolean(item, 'Processing') === true) return 'pending';
  return readBoolean(item, 'Created') === false ? 'creating' : 'available';
};

/** Every endpoint the domain publishes: the public one, or the VPC ones. */
const endpointsOf = (item: Json): readonly string[] => {
  const single = readString(item, 'Endpoint');
  if (single !== undefined) return [single];
  const map = readObject(item, 'Endpoints') ?? {};
  return Object.values(map).filter((value): value is string => typeof value === 'string');
};

const domainPiece = async (ctx: ScanContext, item: Json) => {
  const name = readString(item, 'DomainName');
  const arn = readString(item, 'ARN');
  if (name === undefined || arn === undefined) return undefined;
  const vpcOptions = readObject(item, 'VPCOptions');
  const subnets = vpcOptions === undefined ? [] : readStrings(vpcOptions, 'SubnetIds');
  const vpcId = vpcOptions === undefined ? undefined : readString(vpcOptions, 'VPCId');
  const [networkId, subnetId] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const tags = indexedTags(ctx, arn);
  const resource = await buildNode(ctx.node, {
    type: DOMAIN,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    state: domainState(item),
    tags,
    network: { dnsNames: endpointsOf(item) },
    exposure: vpcOptions === undefined ? 'public' : 'internal',
    size: {
      cpu: readNumber(item, 'ClusterConfig.InstanceCount'),
      storageGb: readNumber(item, 'EBSOptions.VolumeSize'),
    },
    ...(networkId === undefined && subnetId === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(subnetId === undefined ? {} : { subnetId }) } }),
    raw: item,
  });
  const groups = vpcOptions === undefined ? [] : readStrings(vpcOptions, 'SecurityGroupIds');
  const relationships: readonly Relationship[] = [
    ...(subnetId === undefined ? [] : [edge('contains', subnetId, resource.id)]),
    ...(await Promise.all(
      groups.map(async (id) => edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, id)))),
    )),
  ];
  return { resource, relationships };
};

/** OpenSearch Service domains, once per region. */
export const openSearchHandler: ServiceHandler = Object.freeze({
  service: 'opensearch' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'opensearch', 'opensearch:ListDomainNames', {}, 'DomainNames');
    const names = listed.value.flatMap((entry) => {
      const name = readString(entry, 'DomainName');
      return name === undefined ? [] : [name];
    });
    const described = await Promise.all(
      chunk(names, DESCRIBE_BATCH).map((batch) =>
        listItems(ctx, 'opensearch', 'opensearch:DescribeDomains', { DomainNames: batch }, 'DomainStatusList'),
      ),
    );
    const pieces = (
      await Promise.all(described.flatMap((batch) => batch.value).map((item) => domainPiece(ctx, item)))
    ).filter((piece): piece is NonNullable<typeof piece> => piece !== undefined);
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      coverage: [
        ...listed.coverage,
        ...described.flatMap((batch) => batch.coverage),
        okRow(ctx, 'opensearch', resources.length),
      ],
    };
  },
});
