// SPDX-License-Identifier: MIT

/**
 * ARN parsing and construction.
 *
 * The ARN is the `nativeId` of every AWS resource (03-ARCHITECTURE.md §4), but a
 * large part of the EC2 API returns bare identifiers (`i-…`, `vpc-…`,
 * `subnet-…`), so the provider builds the ARN from the identifier, the region
 * and the account. {@link buildArn} is the only place that happens.
 *
 * Everything here is pure string handling; nothing validates against AWS.
 */

/** The six fields of an ARN, `resource` split into its type and id when a separator is present. */
export interface ArnParts {
  readonly partition: string;
  readonly service: string;
  /** Empty for global services (IAM, S3, CloudFront, Route 53). */
  readonly region: string;
  /** Empty for services that omit it (S3 buckets). */
  readonly account: string;
  /** `instance` in `instance/i-abc`; empty when the resource has no type prefix. */
  readonly resourceType: string;
  /** `i-abc` in `instance/i-abc`; the whole resource field when there is no type. */
  readonly resourceId: string;
  /** The resource field verbatim, separators included. */
  readonly resource: string;
}

const ARN_PREFIX = 'arn:';
const ARN_FIELD_COUNT = 6;

const splitResource = (resource: string): { readonly resourceType: string; readonly resourceId: string } => {
  const separator = resource.search(/[/:]/);
  if (separator < 0) return { resourceType: '', resourceId: resource };
  return { resourceType: resource.slice(0, separator), resourceId: resource.slice(separator + 1) };
};

/**
 * Parses an ARN.
 *
 * @param arn - the candidate string.
 * @returns its parts, or `undefined` when the string is not an ARN.
 */
export const parseArn = (arn: string): ArnParts | undefined => {
  if (!arn.startsWith(ARN_PREFIX)) return undefined;
  const fields = arn.split(':');
  if (fields.length < ARN_FIELD_COUNT) return undefined;
  const [, partition = '', service = '', region = '', account = ''] = fields;
  if (partition === '' || service === '') return undefined;
  const resource = fields.slice(ARN_FIELD_COUNT - 1).join(':');
  if (resource === '') return undefined;
  return { partition, service, region, account, resource, ...splitResource(resource) };
};

/** `true` when `value` parses as an ARN. */
export const isArn = (value: string): boolean => parseArn(value) !== undefined;

/** Fields {@link buildArn} needs; `partition` defaults to `aws`. */
export interface BuildArnInput {
  readonly partition?: string;
  readonly service: string;
  readonly region?: string;
  readonly account?: string;
  /** Already-joined resource field, e.g. `instance/i-abc` or `function:name`. */
  readonly resource: string;
}

/** Default partition; overridden from the caller identity ARN in a non-commercial partition. */
export const DEFAULT_PARTITION = 'aws';

/**
 * Builds an ARN from its fields.
 *
 * @param input - the ARN fields; `region` and `account` may be omitted for global services.
 * @returns the ARN string.
 */
export const buildArn = (input: BuildArnInput): string =>
  [
    'arn',
    input.partition ?? DEFAULT_PARTITION,
    input.service,
    input.region ?? '',
    input.account ?? '',
    input.resource,
  ].join(':');

/** Region an ARN belongs to; `undefined` for global ARNs. */
export const arnRegion = (arn: string): string | undefined => {
  const region = parseArn(arn)?.region;
  return region === undefined || region === '' ? undefined : region;
};

/** Account an ARN belongs to; `undefined` when the ARN omits it. */
export const arnAccount = (arn: string): string | undefined => {
  const account = parseArn(arn)?.account;
  return account === undefined || account === '' ? undefined : account;
};

/** `eu-west-1a` → `eu-west-1`; local zones (`eu-west-1-lhr-1a`) keep their parent region. */
export const regionOfZone = (zone: string): string | undefined => {
  const match = /^([a-z]{2}(?:-[a-z]+)+-\d+)/.exec(zone);
  return match?.[1];
};

/**
 * ARN service namespace → CloudFormation namespace, for the services whose two
 * names differ. Anything absent is upper-cased as-is, which is right for the
 * majority (`ec2` → `EC2`, `sqs` → `SQS`).
 */
export const ARN_SERVICE_NAMESPACES: Readonly<Record<string, string>> = Object.freeze({
  apigateway: 'ApiGateway',
  application_autoscaling: 'ApplicationAutoScaling',
  autoscaling: 'AutoScaling',
  cloudformation: 'CloudFormation',
  cloudfront: 'CloudFront',
  cloudtrail: 'CloudTrail',
  cloudwatch: 'CloudWatch',
  codebuild: 'CodeBuild',
  codepipeline: 'CodePipeline',
  cognito: 'Cognito',
  dynamodb: 'DynamoDB',
  ecr: 'ECR',
  ecs: 'ECS',
  eks: 'EKS',
  elasticache: 'ElastiCache',
  elasticbeanstalk: 'ElasticBeanstalk',
  elasticfilesystem: 'EFS',
  elasticloadbalancing: 'ElasticLoadBalancingV2',
  elasticmapreduce: 'EMR',
  es: 'OpenSearchService',
  events: 'Events',
  firehose: 'KinesisFirehose',
  iam: 'IAM',
  kafka: 'MSK',
  kinesis: 'Kinesis',
  kms: 'KMS',
  lambda: 'Lambda',
  logs: 'Logs',
  opensearch: 'OpenSearchService',
  rds: 'RDS',
  redshift: 'Redshift',
  route53: 'Route53',
  s3: 'S3',
  secretsmanager: 'SecretsManager',
  servicediscovery: 'ServiceDiscovery',
  sns: 'SNS',
  sqs: 'SQS',
  ssm: 'SSM',
  states: 'StepFunctions',
  wafv2: 'WAFv2',
});

const pascalCase = (value: string): string =>
  value
    .split(/[-_]/)
    .filter((token) => token !== '')
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1))
    .join('');

/**
 * A candidate CloudFormation type name for an ARN, used by the tagging-index
 * fallback so an un-handled service still appears on the map.
 *
 * The mapping is a heuristic — `arn:aws:elasticfilesystem:…:file-system/fs-1`
 * becomes `AWS::EFS::FileSystem` — and is deliberately allowed to miss: the
 * registry resolves an unknown name to `kind: 'unknown'` without throwing, which
 * is the honest outcome for a resource nothing described.
 *
 * @param arn - the tagged ARN.
 * @returns the candidate type, or `undefined` when the ARN has no resource type.
 */
export const cfnTypeFromArn = (arn: string): string | undefined => {
  const parts = parseArn(arn);
  if (parts === undefined || parts.resourceType === '') return undefined;
  const namespace = ARN_SERVICE_NAMESPACES[parts.service] ?? parts.service.toUpperCase();
  return `AWS::${namespace}::${pascalCase(parts.resourceType)}`;
};
