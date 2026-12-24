// SPDX-License-Identifier: MIT

/**
 * Direct Connect connections.
 *
 * The connection is the physical circuit into an AWS colocation facility, and it
 * is the node an operator looks for when asking how traffic leaves the estate.
 * Virtual interfaces are not emitted: `AWS::DirectConnect::VirtualInterface` has
 * no row in the bundled CloudFormation registry, so every VIF would land as an
 * `unknown` box under a connection that already carries the facts.
 *
 * `DescribeConnections` returns the whole list in one response and carries the
 * tags inline, so the whole service costs one call and one IAM action.
 *
 * A circuit is `internal` exposure: it is private transit, not an internet
 * ingress, whatever the customer routes over it.
 */
import { buildNode } from '../normalize/node.js';
import { readString } from '../read.js';
import type { Json } from '../read.js';
import { dxConnectionArn } from './refs.js';
import { listItems, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const CONNECTION = 'AWS::DirectConnect::Connection';

const connectionPiece = async (ctx: ScanContext, item: Json) => {
  const connectionId = readString(item, 'connectionId');
  if (connectionId === undefined) return undefined;
  const tags = tagsOf(item);
  return buildNode(ctx.node, {
    type: CONNECTION,
    nativeId: dxConnectionArn(ctx, connectionId),
    name: displayName(tags, readString(item, 'connectionName') ?? connectionId),
    akas: [connectionId],
    region: ctx.region,
    stateRaw: readString(item, 'connectionState'),
    tags,
    exposure: 'internal',
    raw: item,
  });
};

/** Direct Connect connections, once per region. */
export const directConnectHandler: ServiceHandler = Object.freeze({
  service: 'directconnect' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'directconnect', 'directconnect:DescribeConnections', {}, 'connections');
    const resources = (await Promise.all(listed.value.map((item) => connectionPiece(ctx, item)))).filter(
      (resource): resource is NonNullable<typeof resource> => resource !== undefined,
    );
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, okRow(ctx, 'directconnect', resources.length)],
    };
  },
});
