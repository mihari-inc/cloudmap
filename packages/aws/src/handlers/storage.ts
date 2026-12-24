// SPDX-License-Identifier: MIT

/**
 * S3 buckets and DynamoDB tables.
 *
 * Buckets are global (03-ARCHITECTURE.md §6.1) and are listed once per scan;
 * their home region is read for the record and kept in `raw`, never as the
 * node's scope. Nothing here reads an object or an item: `s3:GetObject`,
 * `dynamodb:GetItem` and `dynamodb:Scan` are refuse-class actions the policy
 * never grants.
 */
import { buildNode } from '../normalize/node.js';
import { readNumber, readObjects, readString, readTags, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { bucketArn } from './refs.js';
import { getOne, listItems, listStrings, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const BUCKET = 'AWS::S3::Bucket';
const TABLE = 'AWS::DynamoDB::Table';

/** `LocationConstraint` is empty for `us-east-1`, which is the API's way of saying so. */
const bucketRegion = (response: Json | undefined): string =>
  readString(response ?? {}, 'LocationConstraint') ?? 'us-east-1';

const bucketPiece = async (ctx: ScanContext, item: Json) => {
  const name = readString(item, 'Name');
  if (name === undefined) return undefined;
  const [location, tagging] = await Promise.all([
    getOne(ctx, 's3', 's3:GetBucketLocation', { Bucket: name }),
    getOne(ctx, 's3', 's3:GetBucketTagging', { Bucket: name }),
  ]);
  const region = bucketRegion(location.value);
  const tags = tagsOf({ TagSet: readObjects(tagging.value, 'TagSet') });
  const dnsNames = [`${name}.s3.amazonaws.com`, `${name}.s3.${region}.amazonaws.com`];
  const resource = await buildNode(ctx.node, {
    type: BUCKET,
    nativeId: bucketArn(ctx, name),
    name: displayName(tags, name),
    akas: [name, ...dnsNames],
    state: 'available',
    tags,
    network: { dnsNames },
    exposure: 'unknown',
    createdAt: readString(item, 'CreationDate'),
    raw: { ...item, BucketRegion: region },
  });
  return { resource, coverage: [...location.coverage, ...tagging.coverage] };
};

const tablePiece = async (ctx: ScanContext, name: string) => {
  const described = await getOne(ctx, 'dynamodb', 'dynamodb:DescribeTable', { TableName: name });
  const table = readWrapped(described.value, 'Table');
  const arn = readString(table, 'TableArn');
  if (arn === undefined) return { coverage: described.coverage };
  const tagged = await listItems(ctx, 'dynamodb', 'dynamodb:ListTagsOfResource', { ResourceArn: arn }, 'Tags');
  const tags = readTags(tagged.value);
  const resource = await buildNode(ctx.node, {
    type: TABLE,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    stateRaw: readString(table, 'TableStatus'),
    tags,
    exposure: 'none',
    size: { storageGb: bytesToGb(readNumber(table, 'TableSizeBytes')) },
    createdAt: readString(table, 'CreationDateTime'),
    raw: table,
  });
  return { resource, coverage: [...described.coverage, ...tagged.coverage] };
};

const BYTES_PER_GB = 1024 ** 3;

const bytesToGb = (bytes: number | undefined): number | undefined =>
  bytes === undefined ? undefined : bytes / BYTES_PER_GB;

/** Buckets: a global service, listed once per scan. */
export const s3Handler: ServiceHandler = Object.freeze({
  service: 's3' as const,
  scope: 'global' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 's3', 's3:ListBuckets', {}, 'Buckets');
    const pieces = (await Promise.all(listed.value.map((item) => bucketPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const resources = pieces.map((piece) => piece.resource);
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 's3', resources.length)],
    };
  },
});

/** DynamoDB tables, once per region. */
export const dynamoDbHandler: ServiceHandler = Object.freeze({
  service: 'dynamodb' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listStrings(ctx, 'dynamodb', 'dynamodb:ListTables', {}, 'TableNames');
    const pieces = await Promise.all(listed.value.map((name) => tablePiece(ctx, name)));
    const resources = pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource]));
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, ...pieces.flatMap((piece) => piece.coverage), okRow(ctx, 'dynamodb', resources.length)],
    };
  },
});
