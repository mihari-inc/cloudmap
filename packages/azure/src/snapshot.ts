// SPDX-License-Identifier: MIT

/**
 * Snapshot assembly: ARG rows in, one `cloudmap.snapshot/v1` out.
 *
 * The containment tree is built by the engine, not here. This module supplies
 * what that pass consumes — the parent hints `normalize.ts` read off each ARM
 * id, and the edges of `relations.ts` — and the chain the engine then walks for
 * Azure is management group → subscription → resource group → resource →
 * child resource. That chain is what makes **Group By resource group** work on
 * the result: a subnet nested under its virtual network still resolves to
 * `shop-net`, because the group key walks the tree rather than reading a
 * field off the row.
 *
 * `Snapshot.id` is the engine's content hash, so an unchanged estate hashes
 * identically and an agent can coalesce two pushes into one.
 */
import { applyContainment, buildContainment, computeStats, contentHash } from '@mihari/cloudmap';
import type { Coverage, Relationship, Resource, ScopeRef, Snapshot } from '@mihari/cloudmap';

import { SUBSCRIPTION_TYPE } from './arm-id.js';
import { newContext, normalizeRow } from './normalize.js';
import { buildIndex, deriveRelationships } from './relations.js';
import type { ArgRow } from './types.js';

/** Options of {@link buildSnapshot}. */
export interface SnapshotOptions {
  /** Instant stamped on every row; now by default. */
  readonly observedAt?: string;
  /** Rows a collector already knows failed (a subscription it was denied). */
  readonly coverage?: readonly Coverage[];
}

/** The rows and edges of a batch, before containment. */
export interface NormalizedBatch {
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
}

/**
 * Normalises a set of ARG rows into resources and edges.
 *
 * @param rows - rows from `ResourceContainers` and `Resources`, in any order.
 * @param options - the observation instant.
 * @returns the resources and the edges, before the engine's containment pass.
 */
export const normalizeBatch = async (rows: readonly ArgRow[], options: SnapshotOptions = {}): Promise<NormalizedBatch> => {
  const context = newContext({ ...(options.observedAt === undefined ? {} : { observedAt: options.observedAt }) });
  const resources = await Promise.all(rows.map(async (row) => await normalizeRow(row, context)));
  return { resources, relationships: deriveRelationships(rows, buildIndex(resources)) };
};

/** One `ScopeRef` per subscription the batch carried a container row for. */
const scopesOf = (rows: readonly ArgRow[], resources: readonly Resource[]): readonly ScopeRef[] => {
  const named = new Map(rows.filter((row) => row.type.toLowerCase() === SUBSCRIPTION_TYPE).map((row) => [(row.subscriptionId ?? '').toLowerCase(), row.name]));
  const seen = [...new Set(resources.map((resource) => resource.scope.account))].filter((account) => account !== '').sort();
  return seen.map((account) => {
    const name = named.get(account);
    return name === undefined ? { provider: 'azure' as const, externalId: account } : { provider: 'azure' as const, externalId: account, name };
  });
};

/** One `ok` coverage row per ARM namespace actually seen, plus whatever the collector reported. */
const coverageOf = (resources: readonly Resource[], reported: readonly Coverage[]): Coverage[] => {
  const failed = new Set(reported.map((row) => row.service));
  const ok: Coverage[] = [...new Set(resources.map((resource) => resource.service))]
    .filter((service) => service !== '' && !failed.has(service))
    .sort()
    .map((service) => ({
      provider: 'azure' as const,
      service,
      status: 'ok' as const,
      rows: resources.filter((resource) => resource.service === service).length,
    }));
  return [...ok, ...reported].sort((a, b) => (a.service < b.service ? -1 : a.service > b.service ? 1 : 0));
};

/**
 * Builds a complete snapshot from a set of ARG rows.
 *
 * @param rows - every row the discovery read, containers included.
 * @param options - the observation instant and any reported coverage failure.
 * @returns a `cloudmap.snapshot/v1` snapshot whose `id` is its content hash.
 */
export const buildSnapshot = async (rows: readonly ArgRow[], options: SnapshotOptions = {}): Promise<Snapshot> => {
  const batch = await normalizeBatch(rows, options);
  const resources = applyContainment(batch.resources, buildContainment(batch.resources, batch.relationships));
  const relationships = [...batch.relationships];
  return {
    schema: 'cloudmap.snapshot/v1',
    id: await contentHash({ resources, relationships }),
    takenAt: options.observedAt ?? new Date().toISOString(),
    kind: 'live',
    scopes: [...scopesOf(rows, resources)],
    coverage: coverageOf(resources, options.coverage ?? []),
    resources,
    relationships,
    stats: computeStats(resources, relationships),
  };
};
