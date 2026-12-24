// SPDX-License-Identifier: MIT

/**
 * Catalogue rows for the data, messaging, CDN, DNS and API services.
 *
 * Page sizes follow 05-TECH-DOC.md §11.1 (RDS 100). Every API Gateway read maps
 * to the single `apigateway:GET` action, which the shipped policy scopes to the
 * inventory ARNs of §12.1 rather than `*`, so a wildcard can never authorise
 * `GET /apikeys?includeValues=true`.
 */
import { SINGLE_RESPONSE, page, pages, service } from './operations-build.js';
import type { OperationSpec } from './types.js';

const recordsPage = 100;
const markerPage = page('Marker', 'Marker', 'MaxRecords', recordsPage);
const APIGW_V1 = '@aws-sdk/client-api-gateway';
const APIGW_V2 = '@aws-sdk/client-apigatewayv2';
const APIGW_GET = 'apigateway:GET';
const positionPage = page('position', 'position', 'limit', 500);
const nextTokenPage = page('NextToken', 'NextToken', 'MaxResults', 100);

/** Relational databases: instances, clusters and the subnet groups that place them. */
export const RDS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'rds', client: '@aws-sdk/client-rds', iam: 'rds' },
  [
    { command: 'DescribeDBInstances', paging: markerPage },
    { command: 'DescribeDBClusters', paging: markerPage },
    { command: 'DescribeDBSubnetGroups', paging: markerPage },
    { command: 'ListTagsForResource', paging: SINGLE_RESPONSE },
  ],
);

/** ElastiCache clusters, replication groups and their subnet groups. */
export const ELASTICACHE_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'elasticache', client: '@aws-sdk/client-elasticache', iam: 'elasticache' },
  [
    { command: 'DescribeCacheClusters', paging: markerPage },
    { command: 'DescribeReplicationGroups', paging: markerPage },
    { command: 'DescribeCacheSubnetGroups', paging: markerPage },
    { command: 'ListTagsForResource', paging: SINGLE_RESPONSE },
  ],
);

/** DynamoDB tables; `DescribeTable` is metadata only and never reads an item. */
export const DYNAMODB_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'dynamodb', client: '@aws-sdk/client-dynamodb', iam: 'dynamodb' },
  [
    { command: 'ListTables', paging: page('ExclusiveStartTableName', 'LastEvaluatedTableName', 'Limit', recordsPage) },
    { command: 'DescribeTable', paging: SINGLE_RESPONSE },
    { command: 'ListTagsOfResource', paging: page('NextToken', 'NextToken') },
  ],
);

/** Buckets, their home region and their tags; never an object listing. */
export const S3_OPERATIONS: readonly OperationSpec[] = service(
  { service: 's3', client: '@aws-sdk/client-s3', iam: 's3', scope: 'global' },
  [
    { command: 'ListBuckets', action: 's3:ListAllMyBuckets', paging: SINGLE_RESPONSE },
    { command: 'GetBucketLocation', paging: SINGLE_RESPONSE },
    { command: 'GetBucketTagging', paging: SINGLE_RESPONSE },
  ],
);

/** Queues and their attributes; the provider never receives a message. */
export const SQS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'sqs', client: '@aws-sdk/client-sqs', iam: 'sqs' },
  [
    { command: 'ListQueues', paging: page('NextToken', 'NextToken', 'MaxResults', 1000) },
    { command: 'GetQueueAttributes', paging: SINGLE_RESPONSE },
    { command: 'ListQueueTags', paging: SINGLE_RESPONSE },
  ],
);

/** Topics and their attributes. */
export const SNS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'sns', client: '@aws-sdk/client-sns', iam: 'sns' },
  [
    { command: 'ListTopics', paging: page('NextToken', 'NextToken') },
    { command: 'GetTopicAttributes', paging: SINGLE_RESPONSE },
    { command: 'ListTagsForResource', paging: SINGLE_RESPONSE },
  ],
);

/** Distributions and their origins; a global service, listed once per scan. */
export const CLOUDFRONT_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'cloudfront', client: '@aws-sdk/client-cloudfront', iam: 'cloudfront', scope: 'global' },
  [
    { command: 'ListDistributions', paging: page('Marker', 'DistributionList.NextMarker', 'MaxItems', recordsPage) },
    { command: 'GetDistribution', paging: SINGLE_RESPONSE },
    { command: 'ListTagsForResource', paging: SINGLE_RESPONSE },
  ],
);

/** Hosted zones and their record sets; a global service. */
export const ROUTE53_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'route53', client: '@aws-sdk/client-route-53', iam: 'route53', scope: 'global' },
  [
    { command: 'ListHostedZones', paging: page('Marker', 'NextMarker', 'MaxItems', recordsPage) },
    { command: 'GetHostedZone', paging: SINGLE_RESPONSE },
    {
      command: 'ListResourceRecordSets',
      paging: pages(
        ['StartRecordName', 'StartRecordType', 'StartRecordIdentifier'],
        ['NextRecordName', 'NextRecordType', 'NextRecordIdentifier'],
        'MaxItems',
        recordsPage,
      ),
    },
    { command: 'ListTagsForResource', paging: SINGLE_RESPONSE },
  ],
);

/** REST (v1) and HTTP/WebSocket (v2) APIs, their integrations and custom domains. */
export const APIGATEWAY_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'apigateway', client: APIGW_V1, iam: 'apigateway' },
  [
    { command: 'GetRestApis', action: APIGW_GET, paging: positionPage },
    { command: 'GetResources', action: APIGW_GET, paging: positionPage },
    { command: 'GetDomainNames', action: APIGW_GET, paging: positionPage },
    { command: 'GetApis', action: APIGW_GET, paging: nextTokenPage, client: APIGW_V2 },
    { command: 'GetIntegrations', action: APIGW_GET, paging: nextTokenPage, client: APIGW_V2 },
  ],
);
