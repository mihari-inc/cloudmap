// SPDX-License-Identifier: MIT

/**
 * SQS queues and SNS topics.
 *
 * The provider reads attributes only: `sqs:ReceiveMessage` is a refuse-class
 * action the shipped policy never grants, and no message body is ever seen.
 */
import { buildNode } from '../normalize/node.js';
import { readNumber, readString, readTags, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { getOne, listItems, listStrings, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const QUEUE = 'AWS::SQS::Queue';
const TOPIC = 'AWS::SNS::Topic';

/** `arn:aws:sns:eu-west-1:1:orders` → `orders`. */
const lastArnSegment = (arn: string): string => arn.split(':').at(-1) ?? arn;

const queuePiece = async (ctx: ScanContext, url: string) => {
  const [attributes, tagged] = await Promise.all([
    getOne(ctx, 'sqs', 'sqs:GetQueueAttributes', { QueueUrl: url, AttributeNames: ['All'] }),
    getOne(ctx, 'sqs', 'sqs:ListQueueTags', { QueueUrl: url }),
  ]);
  const attrs = readWrapped(attributes.value, 'Attributes');
  const arn = readString(attrs, 'QueueArn');
  if (arn === undefined) return { coverage: [...attributes.coverage, ...tagged.coverage] };
  const name = lastArnSegment(arn);
  const tags = readTags(tagged.value?.['Tags']);
  const resource = await buildNode(ctx.node, {
    type: QUEUE,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name, url],
    region: ctx.region,
    state: 'available',
    tags,
    exposure: 'internal',
    raw: { ...attrs, QueueUrl: url },
  });
  return { resource, coverage: [...attributes.coverage, ...tagged.coverage] };
};

const topicPiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'TopicArn');
  if (arn === undefined) return { coverage: [] };
  const [attributes, tagged] = await Promise.all([
    getOne(ctx, 'sns', 'sns:GetTopicAttributes', { TopicArn: arn }),
    listItems(ctx, 'sns', 'sns:ListTagsForResource', { ResourceArn: arn }, 'Tags'),
  ]);
  const attrs = readWrapped(attributes.value, 'Attributes');
  const tags = readTags(tagged.value);
  const name = lastArnSegment(arn);
  const resource = await buildNode(ctx.node, {
    type: TOPIC,
    nativeId: arn,
    name: displayName(tags, readString(attrs, 'DisplayName') ?? name),
    akas: [name],
    region: ctx.region,
    state: 'available',
    tags,
    exposure: 'internal',
    size: { cpu: readNumber(attrs, 'SubscriptionsConfirmed') },
    raw: { ...attrs, TopicArn: arn },
  });
  return { resource, coverage: [...attributes.coverage, ...tagged.coverage] };
};

/** SQS queues, once per region. */
export const sqsHandler: ServiceHandler = Object.freeze({
  service: 'sqs' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listStrings(ctx, 'sqs', 'sqs:ListQueues', {}, 'QueueUrls');
    const pieces = await Promise.all(listed.value.map((url) => queuePiece(ctx, url)));
    const resources = pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource]));
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'sqs', resources.length)],
    };
  },
});

/** SNS topics, once per region. */
export const snsHandler: ServiceHandler = Object.freeze({
  service: 'sns' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'sns', 'sns:ListTopics', {}, 'Topics');
    const pieces = await Promise.all(listed.value.map((item) => topicPiece(ctx, item)));
    const resources = pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource]));
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'sns', resources.length)],
    };
  },
});
