// SPDX-License-Identifier: MIT

/**
 * The enumerated catalogue of every AWS request this provider can make.
 *
 * Nothing outside this table may reach the port: `discover.ts` looks an
 * operation up by name and `policy-coverage.test.ts` compares the table's
 * actions with the shipped `policies.aws` document in both directions, so a new
 * API call without a policy line — and a policy line without a caller — both
 * fail CI.
 */
import {
  ACCOUNT_OPERATIONS,
  EC2_OPERATIONS,
  STS_OPERATIONS,
  TAG_OPERATIONS,
} from './operations-core.js';
import {
  AUTOSCALING_OPERATIONS,
  ECS_OPERATIONS,
  EKS_OPERATIONS,
  ELBV2_OPERATIONS,
  LAMBDA_OPERATIONS,
} from './operations-compute.js';
import {
  APIGATEWAY_OPERATIONS,
  CLOUDFRONT_OPERATIONS,
  DYNAMODB_OPERATIONS,
  ELASTICACHE_OPERATIONS,
  RDS_OPERATIONS,
  ROUTE53_OPERATIONS,
  S3_OPERATIONS,
  SNS_OPERATIONS,
  SQS_OPERATIONS,
} from './operations-data.js';
import { EC2_LONGTAIL_OPERATIONS, LONGTAIL_OPERATIONS } from './operations-longtail.js';
import type { OperationSpec, ServiceKey } from './types.js';

export * from './types.js';
export { SINGLE_RESPONSE, BATCH_REQUEST } from './operations-build.js';

/** Every operation, grouped by service in scan order. */
export const OPERATIONS: readonly OperationSpec[] = Object.freeze([
  ...STS_OPERATIONS,
  ...TAG_OPERATIONS,
  ...ACCOUNT_OPERATIONS,
  ...EC2_OPERATIONS,
  ...EC2_LONGTAIL_OPERATIONS,
  ...ELBV2_OPERATIONS,
  ...AUTOSCALING_OPERATIONS,
  ...ECS_OPERATIONS,
  ...EKS_OPERATIONS,
  ...RDS_OPERATIONS,
  ...LAMBDA_OPERATIONS,
  ...S3_OPERATIONS,
  ...SQS_OPERATIONS,
  ...SNS_OPERATIONS,
  ...DYNAMODB_OPERATIONS,
  ...CLOUDFRONT_OPERATIONS,
  ...ROUTE53_OPERATIONS,
  ...ELASTICACHE_OPERATIONS,
  ...APIGATEWAY_OPERATIONS,
  ...LONGTAIL_OPERATIONS,
]);

const BY_NAME: ReadonlyMap<string, OperationSpec> = new Map(OPERATIONS.map((operation) => [operation.name, operation]));

/** Every operation name, in catalogue order. */
export const operationNames = (): readonly string[] => OPERATIONS.map((operation) => operation.name);

/**
 * Looks an operation up.
 *
 * @param name - `<service>:<Command>`, e.g. `ec2:DescribeInstances`.
 * @returns its row, or `undefined` when the catalogue has no such operation.
 */
export const operation = (name: string): OperationSpec | undefined => BY_NAME.get(name);

/** The IAM action an operation authorises against; `undefined` for an unknown name. */
export const operationAction = (name: string): string | undefined => BY_NAME.get(name)?.action;

/** Every operation of one service, in catalogue order. */
export const operationsOf = (key: ServiceKey): readonly OperationSpec[] =>
  OPERATIONS.filter((item) => item.service === key);

/** Every distinct IAM action the catalogue requests, sorted. */
export const requestedActions = (): readonly string[] =>
  Array.from(new Set(OPERATIONS.map((item) => item.action))).sort();
