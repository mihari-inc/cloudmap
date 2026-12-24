// SPDX-License-Identifier: MIT

/**
 * The SDK package registry: the only place `@aws-sdk/client-*` is named.
 *
 * Two properties are deliberate.
 *
 * **Every import is dynamic.** `import '@mihari/cloudmap-aws'` must not pull
 * twenty service clients into a CLI that is about to render a file, so a package
 * is loaded the first time an operation of that service is issued and cached
 * afterwards. The specifiers are still literal, so a bundler resolves them and
 * `conformance.test.ts` can walk the whole registry.
 *
 * **Nothing is looked up by string outside this table.** A command class is
 * fetched by the `command` field of an {@link OperationSpec} row, so an
 * operation that is not in the catalogue cannot name a class here, and a package
 * that is not in the table cannot be loaded at all.
 *
 * Loading a module never performs a request: the credential providers a client
 * is built with are lazy, and nothing resolves them until a command is sent.
 */
import { CloudmapError } from '@mihari/cloudmap';

/** The registry has no loader for the requested package. */
export const E_AWS_SDK_PACKAGE = 'E_AWS_SDK_PACKAGE';
/** The package loaded, but does not export the class the catalogue names. */
export const E_AWS_SDK_EXPORT = 'E_AWS_SDK_EXPORT';

/** The IAM client. It serves the start-up self-check only, never an inventory call. */
export const IAM_CLIENT = '@aws-sdk/client-iam';

/** Dynamic loader per package; the literal specifiers are what a bundler resolves. */
const LOADERS: Readonly<Record<string, () => Promise<unknown>>> = Object.freeze({
  '@aws-sdk/client-account': () => import('@aws-sdk/client-account'),
  '@aws-sdk/client-acm': () => import('@aws-sdk/client-acm'),
  '@aws-sdk/client-api-gateway': () => import('@aws-sdk/client-api-gateway'),
  '@aws-sdk/client-apigatewayv2': () => import('@aws-sdk/client-apigatewayv2'),
  '@aws-sdk/client-auto-scaling': () => import('@aws-sdk/client-auto-scaling'),
  '@aws-sdk/client-cloudfront': () => import('@aws-sdk/client-cloudfront'),
  '@aws-sdk/client-direct-connect': () => import('@aws-sdk/client-direct-connect'),
  '@aws-sdk/client-dynamodb': () => import('@aws-sdk/client-dynamodb'),
  '@aws-sdk/client-ec2': () => import('@aws-sdk/client-ec2'),
  '@aws-sdk/client-ecr': () => import('@aws-sdk/client-ecr'),
  '@aws-sdk/client-ecs': () => import('@aws-sdk/client-ecs'),
  '@aws-sdk/client-efs': () => import('@aws-sdk/client-efs'),
  '@aws-sdk/client-eks': () => import('@aws-sdk/client-eks'),
  '@aws-sdk/client-elastic-load-balancing-v2': () => import('@aws-sdk/client-elastic-load-balancing-v2'),
  '@aws-sdk/client-elasticache': () => import('@aws-sdk/client-elasticache'),
  '@aws-sdk/client-eventbridge': () => import('@aws-sdk/client-eventbridge'),
  '@aws-sdk/client-fsx': () => import('@aws-sdk/client-fsx'),
  [IAM_CLIENT]: () => import('@aws-sdk/client-iam'),
  '@aws-sdk/client-kinesis': () => import('@aws-sdk/client-kinesis'),
  '@aws-sdk/client-lambda': () => import('@aws-sdk/client-lambda'),
  '@aws-sdk/client-opensearch': () => import('@aws-sdk/client-opensearch'),
  '@aws-sdk/client-rds': () => import('@aws-sdk/client-rds'),
  '@aws-sdk/client-redshift': () => import('@aws-sdk/client-redshift'),
  '@aws-sdk/client-resource-groups-tagging-api': () => import('@aws-sdk/client-resource-groups-tagging-api'),
  '@aws-sdk/client-route-53': () => import('@aws-sdk/client-route-53'),
  '@aws-sdk/client-s3': () => import('@aws-sdk/client-s3'),
  '@aws-sdk/client-sns': () => import('@aws-sdk/client-sns'),
  '@aws-sdk/client-sqs': () => import('@aws-sdk/client-sqs'),
  '@aws-sdk/client-sts': () => import('@aws-sdk/client-sts'),
  '@aws-sdk/client-wafv2': () => import('@aws-sdk/client-wafv2'),
});

/**
 * Client class exported by each package.
 *
 * Read from the packages' own exports at 3.1127.0 rather than guessed: the
 * casing is not derivable from the package name (`ResourceGroupsTaggingAPIClient`,
 * `ElastiCacheClient`, `APIGatewayClient` vs `ApiGatewayV2Client`, `WAFV2Client`
 * vs `FSxClient`).
 */
const CLIENT_CLASSES: Readonly<Record<string, string>> = Object.freeze({
  '@aws-sdk/client-account': 'AccountClient',
  '@aws-sdk/client-acm': 'ACMClient',
  '@aws-sdk/client-api-gateway': 'APIGatewayClient',
  '@aws-sdk/client-apigatewayv2': 'ApiGatewayV2Client',
  '@aws-sdk/client-auto-scaling': 'AutoScalingClient',
  '@aws-sdk/client-cloudfront': 'CloudFrontClient',
  '@aws-sdk/client-direct-connect': 'DirectConnectClient',
  '@aws-sdk/client-dynamodb': 'DynamoDBClient',
  '@aws-sdk/client-ec2': 'EC2Client',
  '@aws-sdk/client-ecr': 'ECRClient',
  '@aws-sdk/client-ecs': 'ECSClient',
  '@aws-sdk/client-efs': 'EFSClient',
  '@aws-sdk/client-eks': 'EKSClient',
  '@aws-sdk/client-elastic-load-balancing-v2': 'ElasticLoadBalancingV2Client',
  '@aws-sdk/client-elasticache': 'ElastiCacheClient',
  '@aws-sdk/client-eventbridge': 'EventBridgeClient',
  '@aws-sdk/client-fsx': 'FSxClient',
  [IAM_CLIENT]: 'IAMClient',
  '@aws-sdk/client-kinesis': 'KinesisClient',
  '@aws-sdk/client-lambda': 'LambdaClient',
  '@aws-sdk/client-opensearch': 'OpenSearchClient',
  '@aws-sdk/client-rds': 'RDSClient',
  '@aws-sdk/client-redshift': 'RedshiftClient',
  '@aws-sdk/client-resource-groups-tagging-api': 'ResourceGroupsTaggingAPIClient',
  '@aws-sdk/client-route-53': 'Route53Client',
  '@aws-sdk/client-s3': 'S3Client',
  '@aws-sdk/client-sns': 'SNSClient',
  '@aws-sdk/client-sqs': 'SQSClient',
  '@aws-sdk/client-sts': 'STSClient',
  '@aws-sdk/client-wafv2': 'WAFV2Client',
});

/** Every package the adapter can load, sorted. */
export const SDK_PACKAGES: readonly string[] = Object.freeze(Object.keys(LOADERS).sort());

/** The members of an SDK client this package uses; nothing else is relied on. */
export interface SdkClient {
  send(command: object): Promise<unknown>;
  destroy(): void;
}

/** Client configuration the adapter builds. `credentials` is always a provider, never a value. */
export interface SdkClientConfig {
  readonly region: string;
  readonly credentials: unknown;
  /** Pinned to 1: `runtime/backoff.ts` is the single retry authority (05-TECH-DOC.md §11.1). */
  readonly maxAttempts: number;
  /** S3 only: a bucket outside the client's region answers with a redirect, not an error. */
  readonly followRegionRedirects?: boolean;
}

/** Constructor of an SDK client, as this package uses it. */
export type SdkClientConstructor = new (config: SdkClientConfig) => SdkClient;

/** Constructor of an SDK command, as this package uses it. */
export type SdkCommandConstructor = new (input: Readonly<Record<string, unknown>>) => object;

const modules = new Map<string, Promise<unknown>>();

const loaderOf = (packageName: string): (() => Promise<unknown>) => {
  const loader = LOADERS[packageName];
  if (loader === undefined) {
    throw new CloudmapError(
      E_AWS_SDK_PACKAGE,
      `${packageName} is not one of the SDK packages this provider may load; add it to src/adapter/sdk.ts together with its catalogue rows`,
    );
  }
  return loader;
};

/**
 * Loads one SDK package, once.
 *
 * @param packageName - a member of {@link SDK_PACKAGES}.
 * @returns the module namespace.
 * @throws {@link CloudmapError} `E_AWS_SDK_PACKAGE` for a package outside the registry.
 */
export const loadSdkModule = async (packageName: string): Promise<unknown> => {
  const cached = modules.get(packageName);
  if (cached !== undefined) return await cached;
  const pending = loaderOf(packageName)();
  modules.set(packageName, pending);
  return await pending;
};

const exportOf = (module: unknown, packageName: string, name: string): unknown => {
  const value = typeof module === 'object' && module !== null ? (module as Record<string, unknown>)[name] : undefined;
  if (typeof value !== 'function') {
    throw new CloudmapError(
      E_AWS_SDK_EXPORT,
      `${packageName} exports no ${name}; the installed @aws-sdk version does not match the operation catalogue`,
    );
  }
  return value;
};

/**
 * The client class of one package.
 *
 * @param packageName - a member of {@link SDK_PACKAGES}.
 * @returns its `…Client` constructor.
 * @throws {@link CloudmapError} `E_AWS_SDK_PACKAGE` or `E_AWS_SDK_EXPORT`.
 */
export const sdkClientClass = async (packageName: string): Promise<SdkClientConstructor> => {
  const module = await loadSdkModule(packageName);
  const name = CLIENT_CLASSES[packageName];
  if (name === undefined) {
    throw new CloudmapError(E_AWS_SDK_PACKAGE, `${packageName} has a loader but no client class in src/adapter/sdk.ts`);
  }
  return exportOf(module, packageName, name) as SdkClientConstructor;
};

/**
 * One command class of one package.
 *
 * @param packageName - a member of {@link SDK_PACKAGES}.
 * @param command - the class name an {@link OperationSpec} row carries, e.g. `DescribeVpcsCommand`.
 * @returns its constructor.
 * @throws {@link CloudmapError} `E_AWS_SDK_PACKAGE` or `E_AWS_SDK_EXPORT`.
 */
export const sdkCommandClass = async (packageName: string, command: string): Promise<SdkCommandConstructor> => {
  const module = await loadSdkModule(packageName);
  return exportOf(module, packageName, command) as SdkCommandConstructor;
};
