// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap-aws` — the AWS discovery provider.
 *
 * It reads an AWS estate through the ambient credential chain of the process it
 * runs in and returns a `cloudmap.snapshot/v1` snapshot: the twenty-seven APIs of
 * 03-ARCHITECTURE.md §4 and 01-PRD.md FR-DIS-15, the relationship rules ported
 * from Workload Discovery on AWS, and one `unknown` node for every other tagged
 * ARN, so a partial map says so instead of looking complete.
 *
 * Three properties are structural rather than conventional:
 *
 * - **No credential surface.** Nothing in this API accepts a key, a secret or a
 *   session token; `credentials.ts` refuses one if a caller tries.
 * - **No un-enumerated request.** Every call goes through the catalogue in
 *   `api/operations.ts`, whose actions are compared with the shipped
 *   `policies.aws` document in both directions by `policy-coverage.test.ts`.
 * - **No fatal service.** A denied, throttled or timed-out service is a
 *   `Coverage` row and a `partial` run, never a lost scan.
 *
 * @example
 * ```ts
 * import { scanAws } from '@mihari/cloudmap-aws';
 *
 * const { snapshot, status } = await scanAws(api, { regions: ['eu-west-1'] });
 * ```
 */
import { policies } from '@mihari/cloudmap/policy';
import type { PolicyEntry } from '@mihari/cloudmap/policy';

/** Provider identifier used in resource ids and the wire contract. */
export const PROVIDER_ID = 'aws' as const;

/** Whether the provider implementation is available in this build. */
export type ProviderStatus = 'planned' | 'available';

/** Shape of the provider descriptor. */
export interface ProviderPlaceholder {
  readonly id: typeof PROVIDER_ID;
  readonly status: ProviderStatus;
}

/** Immutable description of the provider as shipped in this build. */
export const provider: ProviderPlaceholder = Object.freeze({ id: PROVIDER_ID, status: 'available' });

/**
 * The least-privilege policy this provider needs.
 *
 * It is a re-export of the engine's `policies.aws` data, never a second copy:
 * `cloudmap policy aws` and this function print the same bytes.
 */
export const policy = (): readonly PolicyEntry[] => Object.freeze([policies.aws]);

export { scanAws, DEFAULT_CONCURRENCY, E_AWS_IDENTITY_UNAVAILABLE } from './discover.js';
export type { ScanOptions, ScanProgress, ScanResult } from './discover.js';

/**
 * The SDK adapter. `cloudmap discover aws` and `cloudmap agent --cloud aws`
 * look these two names up on this module: `createAwsApi` is the adapter over the
 * {@link AwsApi} port, `simulatePrincipalPolicy` the optional start-up probe.
 */
export { DEFAULT_GLOBAL_REGION, E_AWS_ADAPTER_OPTION, createAwsApi } from './adapter/api.js';
export type { AwsApiAdapter, AwsApiDeps, AwsApiOptions } from './adapter/api.js';
export {
  E_AWS_ADAPTER_UNKNOWN,
  E_AWS_SELF_CHECK_UNAVAILABLE,
  MAX_SIMULATED_ACTIONS,
  SELF_CHECK_OPERATIONS,
  SIMULATION_BROAD_RESOURCE,
  simulatePrincipalPolicy,
} from './adapter/simulate.js';
export type { SelfCheckOperation } from './adapter/simulate.js';
export { E_AWS_SDK_EXPORT, E_AWS_SDK_PACKAGE, SDK_PACKAGES } from './adapter/sdk.js';

export {
  DISCOVERY_SERVICES,
  GLOBAL_REGION,
  OPERATIONS,
  SERVICE_KEYS,
  operation,
  operationAction,
  operationNames,
  operationsOf,
  requestedActions,
} from './api/operations.js';
export type { AwsApi, AwsCall, AwsResponse, OperationSpec, PagingSpec, ServiceKey } from './api/operations.js';

export {
  AMBIENT_SOURCES,
  E_AWS_EXTERNAL_ID_SOURCE,
  E_AWS_STATIC_CREDENTIALS,
  EXTERNAL_ID_ENV,
  assertNoStaticCredentials,
  credentialPlan,
  readExternalId,
} from './credentials.js';
export type { CredentialPlan, ExternalIdSource, RoleHop } from './credentials.js';

export { DEFAULT_MAX_PAGES, E_AWS_UNKNOWN_OPERATION } from './runtime/paginate.js';
export { DEFAULT_MAX_ATTEMPTS, MAX_BACKOFF_MS } from './runtime/backoff.js';
export { classifyFailure, mergeCoverage, runStatus } from './runtime/coverage.js';
export { planRegions } from './runtime/regions.js';
export type { RegionPlan, RegionPlanInput } from './runtime/regions.js';

export { AWS_COVERAGE, awsCoverageCatalogue, awsCoverageOf } from './coverage.js';
export type { CoverageService, CoverageSupport } from './coverage.js';

export { buildArn, cfnTypeFromArn, isArn, parseArn } from './arn.js';
export type { ArnParts } from './arn.js';
export { AWS_RAW_ALLOWLIST } from './normalize/allowlist.js';
export { awsRegistry, resolveAwsType } from './normalize/registry.js';
