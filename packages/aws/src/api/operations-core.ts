// SPDX-License-Identifier: MIT

/**
 * Catalogue rows for the identity, index and EC2 passes.
 *
 * Page sizes follow 05-TECH-DOC.md §11.1: EC2 1000 per page, the Resource Groups
 * Tagging API 100. Pagination shapes are taken from the published API reference;
 * the four unpaginated EC2 calls are unpaginated in the API itself, not by choice
 * (verified against the EC2 API reference, 2026-09-09).
 */
import { SINGLE_RESPONSE, page, service } from './operations-build.js';
import type { OperationSpec } from './types.js';

const EC2_PAGE = 1000;
const EC2_TEMPLATE_PAGE = 200;

/** `sts:GetCallerIdentity` — the account, the principal ARN and the partition. */
export const STS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'sts', client: '@aws-sdk/client-sts', iam: 'sts', scope: 'global' },
  [{ command: 'GetCallerIdentity', paging: SINGLE_RESPONSE }],
);

/** The Resource Groups Tagging index pass: every tagged ARN in a region. */
export const TAG_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'tag', client: '@aws-sdk/client-resource-groups-tagging-api', iam: 'tag' },
  [{ command: 'GetResources', paging: page('PaginationToken', 'PaginationToken', 'ResourcesPerPage', 100) }],
);

/** The optional opt-in-region lookup; its `AccessDenied` is a silent skip (05-TECH-DOC.md §12.1). */
export const ACCOUNT_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'account', client: '@aws-sdk/client-account', iam: 'account', scope: 'global' },
  [{ command: 'ListRegions', paging: page('NextToken', 'NextToken', 'MaxResults', 50) }],
);

const ec2Page = page('NextToken', 'NextToken', 'MaxResults', EC2_PAGE);

/** EC2: the networking and compute backbone of the map. */
export const EC2_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'ec2', client: '@aws-sdk/client-ec2', iam: 'ec2' },
  [
    { command: 'DescribeRegions', paging: SINGLE_RESPONSE, scope: 'global' },
    { command: 'DescribeAvailabilityZones', paging: SINGLE_RESPONSE },
    { command: 'DescribeVpcs', paging: ec2Page },
    { command: 'DescribeSubnets', paging: ec2Page },
    { command: 'DescribeInstances', paging: ec2Page },
    { command: 'DescribeNetworkInterfaces', paging: ec2Page },
    { command: 'DescribeSecurityGroups', paging: ec2Page },
    { command: 'DescribeRouteTables', paging: ec2Page },
    { command: 'DescribeInternetGateways', paging: ec2Page },
    { command: 'DescribeNatGateways', paging: ec2Page },
    { command: 'DescribeVpnGateways', paging: SINGLE_RESPONSE },
    { command: 'DescribeVolumes', paging: ec2Page },
    { command: 'DescribeAddresses', paging: SINGLE_RESPONSE },
    { command: 'DescribeVpcPeeringConnections', paging: ec2Page },
    { command: 'DescribeTransitGatewayAttachments', paging: ec2Page },
    { command: 'DescribeLaunchTemplateVersions', paging: page('NextToken', 'NextToken', 'MaxResults', EC2_TEMPLATE_PAGE) },
  ],
);
