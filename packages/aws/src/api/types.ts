// SPDX-License-Identifier: MIT

/**
 * The AWS API port.
 *
 * The provider never imports an SDK client directly. It issues {@link AwsCall}s
 * against an {@link AwsApi}, and a thin adapter binds those calls to the
 * `@aws-sdk/client-*` commands named in {@link OperationSpec}. Two things follow:
 *
 * 1. every request the provider can make is enumerated in one table, which is
 *    what `policy-coverage.test.ts` compares against the shipped IAM policy;
 * 2. the tests replay recorded responses through the same port the adapter
 *    implements, so no test needs a live account or an SDK mock.
 *
 * The port has no credential surface at all: an {@link AwsApi} is built by an
 * adapter from the ambient credential chain of the process, and there is no
 * parameter anywhere on this interface through which a key could be passed.
 */

/** The twenty-seven AWS APIs a scan talks to, plus the optional Account API. */
export const SERVICE_KEYS = Object.freeze([
  'sts',
  'tag',
  'account',
  'ec2',
  'elbv2',
  'autoscaling',
  'ecs',
  'eks',
  'rds',
  'lambda',
  's3',
  'sqs',
  'sns',
  'dynamodb',
  'cloudfront',
  'route53',
  'elasticache',
  'apigateway',
  'efs',
  'fsx',
  'redshift',
  'opensearch',
  'kinesis',
  'eventbridge',
  'wafv2',
  'acm',
  'ecr',
  'directconnect',
] as const);

/** One of {@link SERVICE_KEYS}. */
export type ServiceKey = (typeof SERVICE_KEYS)[number];

/**
 * The twenty-five services that contribute nodes to the map. `sts` establishes
 * the identity, `tag` builds the index pass and `account` is the optional opt-in
 * region lookup; none of the three is a per-region discovery unit.
 */
export const DISCOVERY_SERVICES: readonly ServiceKey[] = Object.freeze([
  'ec2',
  'elbv2',
  'autoscaling',
  'ecs',
  'eks',
  'rds',
  'lambda',
  's3',
  'sqs',
  'sns',
  'dynamodb',
  'cloudfront',
  'route53',
  'elasticache',
  'apigateway',
  'efs',
  'fsx',
  'redshift',
  'opensearch',
  'kinesis',
  'eventbridge',
  'wafv2',
  'acm',
  'ecr',
  'directconnect',
] as const);

/** Whether an API is called once for the whole partition or once per region. */
export type OperationScope = 'global' | 'regional';

/**
 * How one operation is paginated.
 *
 * `inputToken[i]` is the request member that carries `outputToken[i]` of the
 * previous response; Route 53 record sets need two of them, which is why both
 * are lists. `outputToken` entries are dotted paths because CloudFront nests
 * its marker under `DistributionList`.
 */
export interface PagingSpec {
  readonly inputToken: readonly string[];
  readonly outputToken: readonly string[];
  /** Request member that caps the page size; omitted when the API has none. */
  readonly limitKey?: string;
  /** Value written into `limitKey` (05-TECH-DOC.md §11.1). */
  readonly limitValue?: number;
}

/** One enumerated AWS request the provider is allowed to make. */
export interface OperationSpec {
  /** `<service>:<Command>` — unique, and the key used everywhere else. */
  readonly name: string;
  readonly service: ServiceKey;
  /** SDK command class, e.g. `DescribeInstancesCommand`. */
  readonly command: string;
  /** SDK package the command lives in. */
  readonly client: string;
  /** IAM action the call authorises against; compared with the shipped policy. */
  readonly action: string;
  readonly scope: OperationScope;
  readonly paging?: PagingSpec;
  /** Why this operation is not paginated; set exactly when `paging` is absent. */
  readonly unpaginated?: string;
}

/** A single request against the port. */
export interface AwsCall {
  /** {@link OperationSpec.name}. */
  readonly operation: string;
  /** Region, or {@link GLOBAL_REGION} for a global service. */
  readonly region: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** Region label used for global services (IAM, S3 listing, CloudFront, Route 53). */
export const GLOBAL_REGION = 'global';

/** A response of unknown shape; normalisers read it through `src/read.ts`. */
export type AwsResponse = Readonly<Record<string, unknown>>;

/**
 * The port an adapter implements.
 *
 * @remarks An implementation resolves credentials from the ambient chain only —
 * instance profile, IRSA, EKS Pod Identity, ECS task role, Lambda role or a
 * local profile — and may add the optional `--role-arn` hop. It must never
 * accept a key, a secret or a session token from a caller.
 */
export interface AwsApi {
  /**
   * Issues one enumerated request.
   *
   * @param call - the operation, region and request members.
   * @returns the response body, verbatim.
   * @throws an error carrying an AWS error name (`AccessDenied`, `Throttling`…)
   *   which {@link classifyFailure} maps onto a coverage status.
   */
  send(call: AwsCall): Promise<AwsResponse>;
}
