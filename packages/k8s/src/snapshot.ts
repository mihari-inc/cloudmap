// SPDX-License-Identifier: MIT

/**
 * Snapshot assembly: pruned objects in, one `cloudmap.snapshot/v1` out.
 *
 * The containment tree is not built here — `buildContainment` in the engine
 * owns it. This module only supplies what that pass consumes: the parent hints
 * of `normalize.ts` and the `member_of` edges of `relations.ts`. The chain the
 * engine walks for Kubernetes is cluster → namespace → workload → ReplicaSet /
 * Job → pod → container, so a pod hinted at its namespace and linked to its
 * ReplicaSet lands under the ReplicaSet, and the ReplicaSet under its
 * Deployment: the pod resolves to its Deployment rather than to a bare
 * ReplicaSet.
 *
 * `Snapshot.id` is the engine's `contentHash`, so an unchanged estate hashes
 * identically and the agent can coalesce two pushes into one.
 */
import { applyContainment, buildContainment, computeStats, contentHash, resolveType } from '@mihari/cloudmap';
import type { Coverage, Relationship, Resource, Snapshot } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import { clusterIdentity, clusterScopeRef } from './identity.js';
import type { ClusterIdentity, ClusterIdentityOptions } from './identity.js';
import { clusterResource, newNormalizeContext, normalizeObject } from './normalize.js';
import { buildIndex, deriveRelationships } from './relations.js';

/** Options of {@link buildSnapshot}. */
export interface SnapshotOptions extends ClusterIdentityOptions {
  /** Instant stamped on every row; defaults to now. */
  readonly observedAt?: string;
  /** Rows a collector already knows about (a denied or timed-out watch); `ok` rows are derived. */
  readonly coverage?: readonly Coverage[];
  /** A pre-computed identity, when the caller resolved it once at start-up. */
  readonly cluster?: ClusterIdentity;
}

/** One `ok` coverage row per API group actually seen, plus whatever the collector reported. */
const coverageOf = (resources: readonly Resource[], reported: readonly Coverage[]): Coverage[] => {
  const services = [...new Set(resources.map((resource) => resource.service))].sort();
  const failed = new Set(reported.map((row) => row.service));
  const ok: Coverage[] = services
    .filter((service) => !failed.has(service))
    .map((service) => ({
      provider: 'kubernetes' as const,
      service,
      status: 'ok' as const,
      rows: resources.filter((resource) => resource.service === service).length,
    }));
  return [...ok, ...reported].sort((a, b) => (a.service < b.service ? -1 : a.service > b.service ? 1 : 0));
};

/** The rows and edges of a batch, before containment. */
export interface NormalizedBatch {
  readonly cluster: ClusterIdentity;
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
}

/**
 * Normalises a set of pruned objects into resources and relationships.
 *
 * @param objects - objects already through `pruneObject`.
 * @param options - identity and timestamp options.
 * @returns the cluster identity, the resources (cluster row first) and the edges.
 * @throws CloudmapError `E_K8S_CLUSTER_IDENTITY` when the batch has no `kube-system` namespace.
 */
export const normalizeBatch = async (objects: readonly KubeObject[], options: SnapshotOptions = {}): Promise<NormalizedBatch> => {
  const cluster = options.cluster ?? clusterIdentity(objects, options);
  const observedAt = options.observedAt ?? new Date().toISOString();
  const context = await newNormalizeContext(cluster, objects, observedAt);
  const batches = await Promise.all(objects.map((object) => normalizeObject(object, context)));
  const index = await buildIndex(objects, cluster);
  return {
    cluster,
    resources: [await clusterResource(context), ...batches.flat()],
    relationships: deriveRelationships(objects, index),
  };
};

/**
 * Builds a complete snapshot from a set of pruned objects.
 *
 * @param objects - objects already through `pruneObject`; nothing else ever reaches this function.
 * @param options - identity, timestamp and collector-reported coverage.
 * @returns a `cloudmap.snapshot/v1` snapshot whose `id` is its content hash.
 * @throws CloudmapError `E_K8S_CLUSTER_IDENTITY` when the batch has no `kube-system` namespace.
 */
export const buildSnapshot = async (objects: readonly KubeObject[], options: SnapshotOptions = {}): Promise<Snapshot> => {
  const batch = await normalizeBatch(objects, options);
  const resources = applyContainment(batch.resources, buildContainment(batch.resources, batch.relationships));
  const relationships = [...batch.relationships];
  return {
    schema: 'cloudmap.snapshot/v1',
    id: await contentHash({ resources, relationships }),
    takenAt: options.observedAt ?? new Date().toISOString(),
    kind: 'live',
    scopes: [clusterScopeRef(batch.cluster)],
    coverage: coverageOf(resources, options.coverage ?? []),
    resources,
    relationships,
    stats: computeStats(resources, relationships),
  };
};

/** The engine's view of a Kubernetes type, re-exported so callers need not import the registry. */
export const typeInfo = (type: string): ReturnType<typeof resolveType> => resolveType('kubernetes', type);
