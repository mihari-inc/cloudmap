// SPDX-License-Identifier: MIT

/**
 * Catalogue rows for the FR-DIS-15 long tail: the ten services that had no
 * handler, plus the five EC2 listings the 65-action policy did not grant.
 *
 * Two things are deliberate.
 *
 * **The pagination plans are read, not guessed.** Every `page(...)` below
 * repeats the `createPaginator(Client, Command, inputToken, outputToken,
 * pageSizeToken)` call the pinned `@aws-sdk/client-*` 3.1127.0 package ships for
 * that command, so a listing cannot silently stop at its first page. The
 * commands the SDK ships no paginator for are marked {@link SINGLE_RESPONSE} or
 * {@link BATCH_REQUEST} with the reason, which `policy-coverage.test.ts` asserts
 * is set exactly when `paging` is absent.
 *
 * **No tag-listing call is added.** Six of the ten services return their tags in
 * the describe response (EFS, FSx, Redshift, Direct Connect, and every EC2
 * listing here); for the other four a per-resource `List*Tags` call would buy an
 * extra IAM action and a call per resource for a field the `tag:GetResources`
 * index pass already returns once per region — so those handlers read their tags
 * from that index instead (`handlers/runtime.ts`, `indexedTags`).
 */
import { BATCH_REQUEST, SINGLE_RESPONSE, page, service } from './operations-build.js';
import type { OperationSpec } from './types.js';

/** 05-TECH-DOC.md §11.1 page size for the marker-paginated describe APIs. */
const RECORDS_PAGE = 100;

/** Elastic File System: the file systems and the mount targets that place them. */
export const EFS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'efs', client: '@aws-sdk/client-efs', iam: 'elasticfilesystem' },
  [
    { command: 'DescribeFileSystems', paging: page('Marker', 'NextMarker', 'MaxItems', RECORDS_PAGE) },
    { command: 'DescribeMountTargets', paging: page('Marker', 'NextMarker', 'MaxItems', RECORDS_PAGE) },
  ],
);

/** FSx file systems; one call covers Windows, Lustre, ONTAP and OpenZFS alike. */
export const FSX_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'fsx', client: '@aws-sdk/client-fsx', iam: 'fsx' },
  [{ command: 'DescribeFileSystems', paging: page('NextToken', 'NextToken', 'MaxResults', RECORDS_PAGE) }],
);

/** Redshift clusters and the subnet groups that place them, as for RDS. */
export const REDSHIFT_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'redshift', client: '@aws-sdk/client-redshift', iam: 'redshift' },
  [
    { command: 'DescribeClusters', paging: page('Marker', 'Marker', 'MaxRecords', RECORDS_PAGE) },
    { command: 'DescribeClusterSubnetGroups', paging: page('Marker', 'Marker', 'MaxRecords', RECORDS_PAGE) },
  ],
);

/** OpenSearch Service. The IAM prefix is `es`, which the service key is not. */
export const OPENSEARCH_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'opensearch', client: '@aws-sdk/client-opensearch', iam: 'es' },
  [
    { command: 'ListDomainNames', paging: SINGLE_RESPONSE },
    { command: 'DescribeDomains', paging: BATCH_REQUEST },
  ],
);

/** Kinesis data streams; `DescribeStreamSummary` reads metadata and never a record. */
export const KINESIS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'kinesis', client: '@aws-sdk/client-kinesis', iam: 'kinesis' },
  [
    { command: 'ListStreams', paging: page('NextToken', 'NextToken', 'Limit', RECORDS_PAGE) },
    { command: 'DescribeStreamSummary', paging: SINGLE_RESPONSE },
  ],
);

/** EventBridge buses. The IAM prefix is `events`, which the service key is not. */
export const EVENTBRIDGE_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'eventbridge', client: '@aws-sdk/client-eventbridge', iam: 'events' },
  [{ command: 'ListEventBuses', paging: page('NextToken', 'NextToken', 'Limit', RECORDS_PAGE) }],
);

/** WAFv2 Web ACLs, their rule names and the resources they are associated with. */
export const WAFV2_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'wafv2', client: '@aws-sdk/client-wafv2', iam: 'wafv2' },
  [
    { command: 'ListWebACLs', paging: page('NextMarker', 'NextMarker', 'Limit', RECORDS_PAGE) },
    { command: 'GetWebACL', paging: SINGLE_RESPONSE },
    { command: 'ListResourcesForWebACL', paging: SINGLE_RESPONSE },
  ],
);

/** ACM certificates; `DescribeCertificate` returns metadata, never a private key. */
export const ACM_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'acm', client: '@aws-sdk/client-acm', iam: 'acm' },
  [
    { command: 'ListCertificates', paging: page('NextToken', 'NextToken', 'MaxItems', RECORDS_PAGE) },
    { command: 'DescribeCertificate', paging: SINGLE_RESPONSE },
  ],
);

/** ECR repositories; nothing here lists or pulls an image. */
export const ECR_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'ecr', client: '@aws-sdk/client-ecr', iam: 'ecr' },
  [{ command: 'DescribeRepositories', paging: page('nextToken', 'nextToken', 'maxResults', RECORDS_PAGE) }],
);

/** Direct Connect connections; the API returns the whole list in one response. */
export const DIRECTCONNECT_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'directconnect', client: '@aws-sdk/client-direct-connect', iam: 'directconnect' },
  [{ command: 'DescribeConnections', paging: SINGLE_RESPONSE }],
);

const EC2_PAGE = 1000;
const ec2Page = page('NextToken', 'NextToken', 'MaxResults', EC2_PAGE);

/**
 * The five EC2 listings of FR-DIS-15.
 *
 * They are EC2 rows like any other and are appended to {@link EC2_OPERATIONS} by
 * `operations.ts`. `DescribeVpnConnections` and `DescribeCustomerGateways` are
 * unpaginated in the API itself — the SDK ships no paginator for either, which
 * is the same evidence the four pre-existing unpaginated EC2 calls rest on.
 */
export const EC2_LONGTAIL_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'ec2', client: '@aws-sdk/client-ec2', iam: 'ec2' },
  [
    { command: 'DescribeNetworkAcls', paging: ec2Page },
    { command: 'DescribeVpcEndpoints', paging: ec2Page },
    { command: 'DescribeTransitGateways', paging: ec2Page },
    { command: 'DescribeVpnConnections', paging: SINGLE_RESPONSE },
    { command: 'DescribeCustomerGateways', paging: SINGLE_RESPONSE },
  ],
);

/** Every long-tail row, in the order the scan runs the services. */
export const LONGTAIL_OPERATIONS: readonly OperationSpec[] = Object.freeze([
  ...EFS_OPERATIONS,
  ...FSX_OPERATIONS,
  ...REDSHIFT_OPERATIONS,
  ...OPENSEARCH_OPERATIONS,
  ...KINESIS_OPERATIONS,
  ...EVENTBRIDGE_OPERATIONS,
  ...WAFV2_OPERATIONS,
  ...ACM_OPERATIONS,
  ...ECR_OPERATIONS,
  ...DIRECTCONNECT_OPERATIONS,
]);
