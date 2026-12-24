// SPDX-License-Identifier: MIT

/**
 * Kinesis data streams.
 *
 * `DescribeStreamSummary` is metadata only — shard count, retention, encryption
 * mode. The record-reading calls (`kinesis:GetRecords`, `kinesis:GetShardIterator`)
 * are not in the catalogue, so the policy cannot grant them.
 *
 * A stream has no address of its own: producers and consumers reach it through
 * the regional Kinesis endpoint with the stream name, so the node is `none` for
 * exposure and carries the name as its only alias.
 */
import { buildNode } from '../normalize/node.js';
import { readNumber, readString, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { getOne, indexedTags, listItems, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const STREAM = 'AWS::Kinesis::Stream';

const streamPiece = async (ctx: ScanContext, item: Json) => {
  const name = readString(item, 'StreamName');
  const arn = readString(item, 'StreamARN');
  if (name === undefined || arn === undefined) return undefined;
  const described = await getOne(ctx, 'kinesis', 'kinesis:DescribeStreamSummary', { StreamName: name });
  const summary = readWrapped(described.value, 'StreamDescriptionSummary');
  const shards = readNumber(summary, 'OpenShardCount');
  const tags = indexedTags(ctx, arn);
  const resource = await buildNode(ctx.node, {
    type: STREAM,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    stateRaw: readString(item, 'StreamStatus'),
    tags,
    exposure: 'none',
    // A stream is sized in open shards, which is what its throughput is bought in.
    ...(shards === undefined ? {} : { size: { cpu: shards } }),
    createdAt: readString(item, 'StreamCreationTimestamp'),
    raw: { ...item, ...summary },
  });
  return { resource, coverage: described.coverage };
};

/** Kinesis data streams, once per region. */
export const kinesisHandler: ServiceHandler = Object.freeze({
  service: 'kinesis' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'kinesis', 'kinesis:ListStreams', {}, 'StreamSummaries');
    const pieces = (await Promise.all(listed.value.map((item) => streamPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'kinesis', resources.length)],
    };
  },
});
