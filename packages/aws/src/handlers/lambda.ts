// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * Lambda functions.
 *
 * `lambda:GetFunctionConfiguration` is the second env-revealing call of §7.1.
 * It runs only when the env heuristic is on, and its `Environment.Variables`
 * never leave `env-heuristic.ts`: the names become the node's `envNames`, a
 * value that names an AWS resource becomes a pending `depends_on` edge, and
 * every value is dropped before the node is built.
 */
import type { Relationship } from '@mihari/cloudmap';

import { ENV_NAMES_FIELD } from '../normalize/allowlist.js';
import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readString, readStrings, readTags, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { envEdges } from './env-heuristic.js';
import { securityGroupArn, subnetArn, vpcArn } from './refs.js';
import { getOne, listItems, nodeId, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const FUNCTION = 'AWS::Lambda::Function';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const VPC = 'AWS::EC2::VPC';

/** Reads the configuration only when the env heuristic is enabled. */
const environmentOf = async (ctx: ScanContext, from: string, arn: string) => {
  if (!ctx.envHeuristic) return { names: [] as readonly string[], pending: [] as readonly PendingEdge[], coverage: [] };
  const response = await getOne(ctx, 'lambda', 'lambda:GetFunctionConfiguration', { FunctionName: arn });
  const variables = readTags(readWrapped(response.value, 'Environment')['Variables']);
  const extracted = envEdges(from, variables);
  return { ...extracted, coverage: response.coverage };
};

const tagsFor = async (ctx: ScanContext, arn: string) => {
  const response = await getOne(ctx, 'lambda', 'lambda:ListTags', { Resource: arn });
  return { tags: readTags(response.value?.['Tags']), coverage: response.coverage };
};

const functionPiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'FunctionArn');
  const name = readString(item, 'FunctionName');
  if (arn === undefined || name === undefined) return undefined;
  const id = await nodeId(ctx, FUNCTION, arn);
  const [tagged, environment] = await Promise.all([tagsFor(ctx, arn), environmentOf(ctx, id, arn)]);
  const subnets = readStrings(item, 'VpcConfig.SubnetIds');
  const vpcId = readString(item, 'VpcConfig.VpcId');
  const [networkId, parentSubnet] = await Promise.all([
    vpcId === undefined ? undefined : nodeId(ctx, VPC, vpcArn(ctx, vpcId)),
    subnets[0] === undefined ? undefined : nodeId(ctx, SUBNET, subnetArn(ctx, subnets[0])),
  ]);
  const resource = await buildNode(ctx.node, {
    type: FUNCTION,
    nativeId: arn,
    name: displayName(tagged.tags, name),
    akas: [name],
    region: ctx.region,
    stateRaw: readString(item, 'State'),
    tags: tagged.tags,
    exposure: subnets.length === 0 ? 'unknown' : 'internal',
    size: { memoryMb: readNumber(item, 'MemorySize') },
    ...(networkId === undefined && parentSubnet === undefined
      ? {}
      : { placement: { ...(networkId === undefined ? {} : { networkId }), ...(parentSubnet === undefined ? {} : { subnetId: parentSubnet }) } }),
    raw: { ...item, [ENV_NAMES_FIELD]: environment.names },
  });
  const relationships: readonly Relationship[] = [
    ...(parentSubnet === undefined ? [] : [edge('contains', parentSubnet, resource.id)]),
    ...(await Promise.all(
      subnets.slice(1).map(async (subnet) => edge('member_of', resource.id, await nodeId(ctx, SUBNET, subnetArn(ctx, subnet)))),
    )),
    ...(await Promise.all(
      readStrings(item, 'VpcConfig.SecurityGroupIds').map(async (groupId) =>
        edge('secured_by', resource.id, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, groupId))),
      ),
    )),
  ];
  return { resource, relationships, pending: environment.pending, coverage: [...tagged.coverage, ...environment.coverage] };
};

/** Lambda functions, once per region. */
export const lambdaHandler: ServiceHandler = Object.freeze({
  service: 'lambda' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'lambda', 'lambda:ListFunctions', {}, 'Functions');
    const pieces = (await Promise.all(listed.value.map((item) => functionPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: pieces.flatMap((piece) => piece.relationships),
      pending: pieces.flatMap((piece) => piece.pending),
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'lambda', resources.length)],
    };
  },
});
