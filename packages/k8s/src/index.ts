// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap-k8s` — the Kubernetes discovery provider.
 *
 * It turns a live cluster into a `cloudmap.snapshot/v1` snapshot: informers
 * over the seventeen kinds of `resources.ts`, pruning inside the informer
 * callback, normalisation onto the engine's model, the relation rules of
 * 05-TECH-DOC.md §7.4, and the containment pass of the engine itself. The
 * cluster is identified by the UID of its `kube-system` namespace, never by a
 * name, and each node's `spec.providerID` is carried in `akas` so a cluster and
 * the cloud account under it can be joined later.
 *
 * The package never reads a Secret or a ConfigMap, never keeps `managedFields`,
 * and never keeps an annotation outside the engine's prefix allowlist.
 *
 * ESM-only and free of any NestJS-facing entry point: the Kubernetes client
 * stays on the customer side of the wire, confined to the adapter that
 * implements {@link KubeSource}.
 *
 * @example
 * ```ts
 * import { createCollector } from '@mihari/cloudmap-k8s';
 *
 * const collector = createCollector({ source, name: 'shop-eu' });
 * await collector.start();
 * const snapshot = await collector.snapshot();
 * ```
 */

/** Provider identifier used in resource ids and the wire contract. */
export const PROVIDER_ID = 'kubernetes' as const;

/** Whether the provider implementation is available in this build. */
export type ProviderStatus = 'planned' | 'available';

/** Identity of the provider as shipped in this build. */
export interface ProviderDescriptor {
  readonly id: typeof PROVIDER_ID;
  readonly status: ProviderStatus;
}

/** Immutable description of the provider as shipped in this build. */
export const provider: ProviderDescriptor = Object.freeze({ id: PROVIDER_ID, status: 'available' });

export type { KubeObject, ObjectMeta, OwnerReference, WatchEvent, WatchEventType } from './api-types.js';
export { kubeType, localNameOf, uidOf } from './api-types.js';
export { WATCHED_RESOURCES, NEVER_WATCHED, apiVersionOf, listPathOf } from './resources.js';
export type { WatchedResource } from './resources.js';
export { WORKING_ALLOWLIST, pruneObject } from './prune.js';
export { E_CLUSTER_IDENTITY, IDENTITY_NAMESPACE, clusterIdentity, clusterScopeRef, labelOf } from './identity.js';
export type { ClusterIdentity, ClusterIdentityOptions } from './identity.js';
export { parseProviderId, regionOfZone } from './provider-id.js';
export type { ProviderCloud, ProviderRef } from './provider-id.js';
export { CLUSTER_TYPE, CONTAINER_TYPE, EDGE_ONLY_TYPE_KEYS, clusterResource, idOf, newNormalizeContext, normalizeObject } from './normalize.js';
export type { NormalizeContext } from './normalize.js';
export { buildIndex, deriveRelationships, refKey } from './relations.js';
export type { K8sIndex } from './relations.js';
export { buildSnapshot, normalizeBatch, typeInfo } from './snapshot.js';
export type { NormalizedBatch, SnapshotOptions } from './snapshot.js';
export { DEFAULT_MAX_PER_TYPE, createObjectStore } from './store.js';
export type { ObjectStore, ObjectStoreOptions, StoreStats, TypeOverflow } from './store.js';
export { createCollector } from './collector.js';
export type { Collector, CollectorOptions, KubeSource, ScopeDescription, WatchHandle } from './collector.js';
export { LIST_PAGE_LIMIT, MAX_LIST_PAGES, isExpired, isForbidden, kubeConfigSource, statusError } from './client.js';
export type { CloseHandler, KubeClient, KubeConfigChoice, KubeConfigSource, ListOptions, ListPage, PhaseHandler, WatchPhase, WatchStream } from './client.js';
export { listAll, openWatch } from './watch-stream.js';
export type { ListResult, StreamSink, WatchOutcome } from './watch-stream.js';
export { WATCH_BASE_DELAY_MS, WATCH_JITTER_RATIO, WATCH_MAX_DELAY_MS, createWatcher, runWatchLoop, watchBackoffDelay } from './watcher.js';
export type { WatchBackoffOptions, Watcher, WatcherOptions, WatchLoop } from './watcher.js';
export { E_NOT_GRANTED, E_REVIEW_UNAVAILABLE, createKubeSource, selfSubjectRulesReview } from './source.js';
export type { KubeSourceOptions, ReviewingKubeSource } from './source.js';
export { GRANTED_NOT_WATCHED, REVIEW_RESOURCE, clusterRole, grantKey, grantedResources, keySecretRole, policy, uncoveredResources } from './policy.js';
export { factsFor } from './facts.js';
export type { KindFacts, NetworkFacts, SizeFacts } from './facts.js';
export { parseCpu, parseMemoryMb, parseQuantity, parseStorageGb } from './quantity.js';
