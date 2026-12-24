// SPDX-License-Identifier: MIT

/**
 * Every service handler, in scan order.
 *
 * ## Attribution of the relationship rules
 *
 * The edge rules these handlers apply (`ENI → subnet / security group`,
 * `ALB → target group → instance | IP | Lambda`, `ASG → instances`,
 * `EKS nodegroup → ASG`, `RDS → subnet group`, the Lambda and ECS
 * environment-variable heuristic, `CloudFront → origin`, `Route 53 alias →
 * ELB / CloudFront`, `API Gateway → Lambda`, VPC peering and transit-gateway
 * attachments) are **derived from Workload Discovery on AWS** (Apache-2.0),
 * see `NOTICE`.
 *
 * No source file of that project is present in this tree: the upstream
 * handlers are AWS-Config-item-shaped and were re-expressed against the SDK
 * responses these handlers actually read. The handlers
 * that apply those rules stay under Apache-2.0 and say so in their header; the
 * repository `NOTICE` carries the attribution of the rule set.
 */
import { acmHandler } from './acm.js';
import { apiGatewayHandler } from './apigateway.js';
import { autoScalingHandler } from './autoscaling.js';
import { cloudFrontHandler } from './cloudfront.js';
import { directConnectHandler } from './directconnect.js';
import { ec2Handler } from './ec2.js';
import { ecrHandler } from './ecr.js';
import { ecsHandler } from './ecs.js';
import { efsHandler } from './efs.js';
import { eksHandler } from './eks.js';
import { elastiCacheHandler } from './elasticache.js';
import { elbv2Handler } from './elbv2.js';
import { eventBridgeHandler } from './eventbridge.js';
import { fsxHandler } from './fsx.js';
import { kinesisHandler } from './kinesis.js';
import { lambdaHandler } from './lambda.js';
import { openSearchHandler } from './opensearch.js';
import { rdsHandler } from './rds.js';
import { redshiftHandler } from './redshift.js';
import { route53Handler } from './route53.js';
import { wafv2Handler } from './wafv2.js';
import { snsHandler, sqsHandler } from './messaging.js';
import { dynamoDbHandler, s3Handler } from './storage.js';
import type { ServiceHandler } from './runtime.js';

export * from './runtime.js';
export * from './refs.js';
export * from './scope.js';
export * from './tagging.js';
export { lambdaArnOfIntegration } from './apigateway.js';
export { envEdges, envMapOf, isResourceReference } from './env-heuristic.js';

/**
 * The twenty-five node-producing handlers, in the order a scan runs them: the
 * backbone first, then the workloads, then the data services, and the FR-DIS-15
 * long tail last — nothing in it is a container for anything earlier, so its
 * position costs no edge.
 */
export const HANDLERS: readonly ServiceHandler[] = Object.freeze([
  ec2Handler,
  elbv2Handler,
  autoScalingHandler,
  ecsHandler,
  eksHandler,
  rdsHandler,
  lambdaHandler,
  elastiCacheHandler,
  dynamoDbHandler,
  sqsHandler,
  snsHandler,
  apiGatewayHandler,
  s3Handler,
  cloudFrontHandler,
  route53Handler,
  efsHandler,
  fsxHandler,
  redshiftHandler,
  openSearchHandler,
  kinesisHandler,
  eventBridgeHandler,
  wafv2Handler,
  acmHandler,
  ecrHandler,
  directConnectHandler,
]);

/** Handlers that run once per region. */
export const REGIONAL_HANDLERS: readonly ServiceHandler[] = Object.freeze(
  HANDLERS.filter((handler) => handler.scope === 'regional'),
);

/** Handlers that run once per scan, in the `global` pseudo-region. */
export const GLOBAL_HANDLERS: readonly ServiceHandler[] = Object.freeze(
  HANDLERS.filter((handler) => handler.scope === 'global'),
);
