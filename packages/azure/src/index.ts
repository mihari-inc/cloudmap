// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap-azure` — the Azure discovery provider.
 *
 * It turns an Azure tenant into a `cloudmap.snapshot/v1` snapshot through
 * **Azure Resource Graph**: two KQL queries, paged at the service maximum of
 * 1000 rows with `$skipToken`, batched at 300 subscriptions per query, and
 * paced off the throttling budget ARG reports in its response headers.
 *
 * That last point is the one thing worth knowing before reading the code.
 * ARG throttles by **quota, not by status code**: when the budget is spent it
 * can answer `200` with a short page and no cursor. A client that only retries
 * on `429` reads that as the end of the estate and pushes a topology quietly
 * missing whatever came next. `quota.ts` and `arg-client.ts` exist to make that
 * impossible, and a truncation that cannot be recovered is raised as
 * `E_ARG_TRUNCATED` rather than returned as a short answer.
 *
 * Containment comes from the ARM id itself — an id *is* the path down the
 * management hierarchy — so the tree is exact rather than inferred, and
 * **Group By resource group** works on the result. Edges come from resource
 * properties, through the table in `relations.ts`.
 *
 * The package depends on no Azure SDK: it speaks the ARG REST contract itself
 * so no layer can swallow the quota headers. Authentication is a port —
 * `@azure/identity`'s `TokenCredential` satisfies it structurally.
 *
 * `createAzureTransport()` is the adapter the CLI loads (`cloudmap discover
 * azure`): it builds the transport from the ambient credential, so no caller
 * ever handles one. A library caller that already holds a `TokenCredential`
 * passes it to `createArgTransport` instead.
 *
 * @example
 * ```ts
 * import { createAzureTransport, discover } from '@mihari/cloudmap-azure';
 *
 * const transport = await createAzureTransport();
 * const snapshot = await discover(transport, ['0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d']);
 * ```
 */

/** Provider identifier used in resource ids and the wire contract. */
export const PROVIDER_ID = 'azure' as const;

/** Whether the provider implementation is available in this build. */
export type ProviderStatus = 'planned' | 'available';

/** Identity of the provider as shipped in this build. */
export interface ProviderDescriptor {
  readonly id: typeof PROVIDER_ID;
  readonly status: ProviderStatus;
}

/** Immutable description of the provider as shipped in this build. */
export const provider: ProviderDescriptor = Object.freeze({ id: PROVIDER_ID, status: 'available' });

export type { ArgPage, ArgRequest, ArgResponse, ArgRow, ArgTransport, AzureAccessToken, AzureCredential, Sleep } from './types.js';
export {
  MANAGEMENT_GROUP_TYPE,
  RESOURCE_GROUP_TYPE,
  SUBSCRIPTION_TYPE,
  managementGroupId,
  parseArmId,
  resourceGroupId,
  subscriptionId,
} from './arm-id.js';
export type { ArmId } from './arm-id.js';
export {
  MAX_BACKOFF_MS,
  QUOTA_FLOOR,
  QUOTA_REMAINING_HEADER,
  QUOTA_RESERVE,
  QUOTA_RESETS_HEADER,
  backoffDelayMs,
  isThrottled,
  parseQuota,
} from './quota.js';
export type { QuotaState } from './quota.js';
export { CONTAINERS_QUERY, RESOURCES_QUERY, SUBSCRIPTIONS_QUERY } from './kql.js';
export {
  DEFAULT_RETRY_MS,
  E_ARG_QUERY,
  E_ARG_TRUNCATED,
  MAX_THROTTLE_RETRIES,
  PAGE_TOP,
  SUBSCRIPTION_BATCH,
  batchSubscriptions,
  queryAll,
} from './arg-client.js';
export type { QueryOptions } from './arg-client.js';
export { ARG_ENDPOINT, ARG_SCOPE, E_AZURE_CREDENTIAL, createArgTransport } from './transport.js';
export type { FetchLike, TransportOptions } from './transport.js';
export { E_AZURE_IDENTITY, IDENTITY_SDK, createAzureTransport } from './credential.js';
export type { AzureTransportOptions, SdkLoader } from './credential.js';
export { idOf, newContext, normalizeRow, rawStateOf, stateOf } from './normalize.js';
export type { ContextOptions, NormalizeContext } from './normalize.js';
export { RULES, buildIndex, deriveRelationships } from './relations.js';
export type { AzureIndex } from './relations.js';
export { buildSnapshot, normalizeBatch } from './snapshot.js';
export type { NormalizedBatch, SnapshotOptions } from './snapshot.js';
export { discover, discoverRows } from './discover.js';
export type { DiscoverOptions, DiscoveredRows } from './discover.js';
export { AZURE_READER_ROLE_ID, AZURE_READER_ROLE_NAME, REQUIRED_ACTIONS, azureRoleDocument, policy, uncoveredActions } from './policy.js';
