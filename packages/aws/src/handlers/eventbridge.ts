// SPDX-License-Identifier: MIT

/**
 * EventBridge event buses.
 *
 * Only the buses are nodes. A rule is a routing expression, not a place: it has
 * no address, no placement and no kind in the taxonomy of `model/kinds.ts`, so
 * emitting one would add an `unknown` box per rule to every map for no gain.
 * The buses are what other resources are attached to, and what an operator
 * recognises.
 *
 * `Policy` — the resource policy that says which accounts may put events on the
 * bus — is read by the API but is not allowlisted into `raw`: it is a document
 * that can name principals, and the map does not need it.
 */
import { buildNode } from '../normalize/node.js';
import { readString } from '../read.js';
import type { Json } from '../read.js';
import { indexedTags, listItems, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const EVENT_BUS = 'AWS::Events::EventBus';

const busPiece = async (ctx: ScanContext, item: Json) => {
  const name = readString(item, 'Name');
  const arn = readString(item, 'Arn');
  if (name === undefined || arn === undefined) return undefined;
  const tags = indexedTags(ctx, arn);
  return buildNode(ctx.node, {
    type: EVENT_BUS,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    // The API has no lifecycle member: a bus that is listed exists.
    state: 'available',
    tags,
    exposure: 'internal',
    createdAt: readString(item, 'CreationTime'),
    raw: item,
  });
};

/** EventBridge buses, once per region. */
export const eventBridgeHandler: ServiceHandler = Object.freeze({
  service: 'eventbridge' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'eventbridge', 'eventbridge:ListEventBuses', {}, 'EventBuses');
    const resources = (await Promise.all(listed.value.map((item) => busPiece(ctx, item)))).filter(
      (resource): resource is NonNullable<typeof resource> => resource !== undefined,
    );
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, okRow(ctx, 'eventbridge', resources.length)],
    };
  },
});
