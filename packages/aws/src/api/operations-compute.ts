// SPDX-License-Identifier: MIT

/**
 * Catalogue rows for the load-balancing, scaling and container services.
 *
 * Page sizes follow 05-TECH-DOC.md §11.1: ELBv2 400, ECS 100, Lambda 50.
 * `lambda:GetFunctionConfiguration` and `ecs:DescribeTaskDefinition` are the two
 * env-revealing calls of §7.1: their values are compared in memory and never
 * stored, and `--no-env-heuristic` skips both entirely.
 */
import { BATCH_REQUEST, SINGLE_RESPONSE, page, service } from './operations-build.js';
import type { OperationSpec } from './types.js';

const elbv2Page = page('Marker', 'NextMarker', 'PageSize', 400);
const listPage = page('nextToken', 'nextToken', 'maxResults', 100);

/** Application, network and gateway load balancers, their listeners and targets. */
export const ELBV2_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'elbv2', client: '@aws-sdk/client-elastic-load-balancing-v2', iam: 'elasticloadbalancing' },
  [
    { command: 'DescribeLoadBalancers', paging: elbv2Page },
    { command: 'DescribeTargetGroups', paging: elbv2Page },
    { command: 'DescribeListeners', paging: elbv2Page },
    { command: 'DescribeTargetHealth', paging: BATCH_REQUEST },
    { command: 'DescribeTags', paging: BATCH_REQUEST },
  ],
);

/** Auto Scaling groups; the source of the `member_of` edge onto their instances. */
export const AUTOSCALING_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'autoscaling', client: '@aws-sdk/client-auto-scaling', iam: 'autoscaling' },
  [{ command: 'DescribeAutoScalingGroups', paging: page('NextToken', 'NextToken', 'MaxRecords', 100) }],
);

/** ECS clusters, services, tasks and the task definitions the env heuristic reads. */
export const ECS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'ecs', client: '@aws-sdk/client-ecs', iam: 'ecs' },
  [
    { command: 'ListClusters', paging: listPage },
    { command: 'DescribeClusters', paging: BATCH_REQUEST },
    { command: 'ListServices', paging: listPage },
    { command: 'DescribeServices', paging: BATCH_REQUEST },
    { command: 'ListTasks', paging: listPage },
    { command: 'DescribeTasks', paging: BATCH_REQUEST },
    { command: 'DescribeTaskDefinition', paging: SINGLE_RESPONSE },
  ],
);

/** EKS clusters and their managed node groups. */
export const EKS_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'eks', client: '@aws-sdk/client-eks', iam: 'eks' },
  [
    { command: 'ListClusters', paging: listPage },
    { command: 'DescribeCluster', paging: SINGLE_RESPONSE },
    { command: 'ListNodegroups', paging: listPage },
    { command: 'DescribeNodegroup', paging: SINGLE_RESPONSE },
  ],
);

/** Lambda functions, their VPC configuration and the env names of §7.1. */
export const LAMBDA_OPERATIONS: readonly OperationSpec[] = service(
  { service: 'lambda', client: '@aws-sdk/client-lambda', iam: 'lambda' },
  [
    { command: 'ListFunctions', paging: page('Marker', 'NextMarker', 'MaxItems', 50) },
    { command: 'GetFunctionConfiguration', paging: SINGLE_RESPONSE },
    { command: 'ListTags', paging: SINGLE_RESPONSE },
  ],
);
