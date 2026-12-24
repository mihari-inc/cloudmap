// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap-gcp` — the Google Cloud discovery provider.
 *
 * It turns a Google Cloud organization into a `cloudmap.snapshot/v1` snapshot
 * through Cloud Asset Inventory and nothing else: one `searchAllResources`
 * stream under an enumerated read mask, one `listAssets(RESOURCE)` stream for
 * what the search index does not carry, and the ancestry CAI already computed
 * for containment. Folder and project nesting therefore costs no extra call and
 * is never guessed at from a resource name.
 *
 * The read is metadata only. The grant is two predefined roles —
 * `roles/cloudasset.viewer` and `roles/browser` — printed by `cloudmap policy
 * gcp` from the engine's own copy, and no role that reaches a data plane is
 * ever asked for.
 *
 * ESM-only. The Google SDK is an optional dependency confined to `source.ts`,
 * so the engine, the renderer and every test here run without it.
 *
 * @example
 * ```ts
 * import { buildSnapshot, createCaiSource, discover } from '@mihari/cloudmap-gcp';
 *
 * const source = await createCaiSource();
 * const { assets, coverage } = await discover(source, { scope: 'organizations/700100200300' });
 * const snapshot = await buildSnapshot(assets, { coverage });
 * ```
 */

/** Whether the provider implementation is available in this build. */
export type ProviderStatus = 'planned' | 'available';

/** Identity of the provider as shipped in this build. */
export interface ProviderDescriptor {
  readonly id: 'gcp';
  readonly status: ProviderStatus;
}

/** Immutable description of the provider as shipped in this build. */
export const provider: ProviderDescriptor = Object.freeze({ id: 'gcp', status: 'available' });

export { LIST_CONTENT_TYPE, PROVIDER_ID, SEARCH_PAGE_SIZE, SEARCH_READ_MASK, SOURCE } from './cai-types.js';
export type { Asset, GcpAsset, ResourceSearchResult } from './cai-types.js';
export { ANCESTOR_KINDS, SCOPE_ASSET_TYPES, SCOPE_HOST, ancestorChain, isScopeAsset, parentAncestor, parseAncestor, scopeFullName, scopeRows } from './ancestors.js';
export type { Ancestor } from './ancestors.js';
export { CAI_SERVICE, assetOfAsset, assetOfSearchResult, discover, serviceOf } from './discovery.js';
export type { CaiSource, DiscoverOptions, DiscoveryResult, ListRequest, SearchRequest } from './discovery.js';
export { buildIdIndex, isScopeRow, localNameOf, normalizeAsset, normalizeAssets, regionOf, stateOf, zoneOf } from './normalize.js';
export type { IdIndex, NormalizeOptions } from './normalize.js';
export { buildSnapshot, scopeRefs } from './snapshot.js';
export type { SnapshotOptions } from './snapshot.js';
export { GROUP_BY_PROJECT_KIND, SCOPE_KINDS, typeInfo } from './registry.js';
export { GCP_ROLE_NAMES, policy, policyText, roles } from './policy.js';
export { E_SDK_MISSING, createCaiSource, liveListRequest, liveSearchRequest } from './source.js';
export type { CaiSourceOptions } from './source.js';
