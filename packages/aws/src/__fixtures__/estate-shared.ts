// SPDX-License-Identifier: MIT

/** Identifiers shared by the two halves of the recorded estate. */
const ARN = 'arn:aws:';
const REGION = 'eu-west-1';
const ACCOUNT = '123456789012';
const ALB_ARN = `${ARN}elasticloadbalancing:${REGION}:${ACCOUNT}:loadbalancer/app/web/50dc6c495c0c9188`;
const TG_ARN = `${ARN}elasticloadbalancing:${REGION}:${ACCOUNT}:targetgroup/web/73e2d6bc24d8a067`;
const LAMBDA_ARN = `${ARN}lambda:${REGION}:${ACCOUNT}:function:orders-api`;
const QUEUE_ARN = `${ARN}sqs:${REGION}:${ACCOUNT}:orders`;
const QUEUE_URL = `https://sqs.${REGION}.amazonaws.com/${ACCOUNT}/orders`;
const TOPIC_ARN = `${ARN}sns:${REGION}:${ACCOUNT}:alerts`;
const TABLE_ARN = `${ARN}dynamodb:${REGION}:${ACCOUNT}:table/orders`;
const RDS_ARN = `${ARN}rds:${REGION}:${ACCOUNT}:db:orders`;
const EFS_ARN = `${ARN}elasticfilesystem:${REGION}:${ACCOUNT}:file-system/fs-0abc`;
const TASK_DEFINITION_ARN = `${ARN}ecs:${REGION}:${ACCOUNT}:task-definition/web:7`;


/** A value that must never leave `env-heuristic.ts`; asserted absent from every snapshot. */
export const SECRET_ENV_VALUE = 'AKIAIOSFODNN7EXAMPLE';

/** ARNs the estate contains, for assertions. */
export const ESTATE_ARNS = Object.freeze({
  loadBalancer: ALB_ARN,
  targetGroup: TG_ARN,
  lambda: LAMBDA_ARN,
  queue: QUEUE_ARN,
  topic: TOPIC_ARN,
  table: TABLE_ARN,
  database: RDS_ARN,
  fileSystem: EFS_ARN,
  bucket: 'arn:aws:s3:::assets-eu',
  distribution: `${ARN}cloudfront::${ACCOUNT}:distribution/E1ABCDEF`,
  hostedZone: 'arn:aws:route53:::hostedzone/Z1EXAMPLE',
});

/** An AWS `{ Key, Value }` tag entry. */
export const tag = (key: string, value: string): { Key: string; Value: string } => ({ Key: key, Value: value });

export { ARN, REGION, ACCOUNT, ALB_ARN, TG_ARN, LAMBDA_ARN, QUEUE_ARN, QUEUE_URL, TOPIC_ARN, TABLE_ARN, RDS_ARN, EFS_ARN, TASK_DEFINITION_ARN };
