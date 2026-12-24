// SPDX-License-Identifier: MIT

/**
 * A recorded estate in `eu-west-1`, account `123456789012`: one VPC with a
 * public and a private subnet, an ALB in front of an Auto Scaling group of EC2
 * instances, an ECS service, an EKS cluster, an RDS instance, a Lambda, a Redis
 * cluster, a DynamoDB table, a queue, a topic, an HTTP API, a bucket, a
 * CloudFront distribution, a hosted zone — and one tagged EFS file system no
 * handler covers, which must still reach the map as `unknown`.
 *
 * Shapes are derived from the published AWS API references (verified
 * 2026-09-09), **not captured from a live account**: this repository has no AWS
 * credentials and never acquires any. Every identifier is synthetic. The Lambda
 * and the ECS task definition carry a deliberate secret-looking environment
 * value, which `discover.test.ts` asserts never appears in a snapshot.
 */
import type { RecordedResponses } from '../testing.js';
import { EC2_FIXTURE } from './ec2.js';
import { ESTATE_COMPUTE } from './estate-compute.js';
import { ESTATE_DATA } from './estate-data.js';

export { ESTATE_ARNS, SECRET_ENV_VALUE } from './estate-shared.js';

/** The whole recorded estate. */
export const ESTATE_FIXTURE: RecordedResponses = Object.freeze({
  ...EC2_FIXTURE,
  ...ESTATE_COMPUTE,
  ...ESTATE_DATA,
});
