// SPDX-License-Identifier: MIT

/**
 * Snapshot assembly: CAI assets in, one `cloudmap.snapshot/v1` out.
 *
 * `normalize.ts` has already set every parent from CAI's ancestry, so the
 * engine's containment pass runs over rows that agree with it; it is run all the
 * same, because it is the pass the renderer and Group By use, and a snapshot
 * whose `parentId` disagreed with the drawn tree would be a trap.
 *
 * `Snapshot.id` is the engine's `contentHash`, so an unchanged estate hashes
 * identically and a scheduled agent can coalesce two pushes into one.
 */
import { applyContainment, buildContainment, computeStats, contentHash } from '@mihari/cloudmap';
import type { Coverage, Resource, ScopeRef, Snapshot } from '@mihari/cloudmap';

import { PROVIDER_ID } from './cai-types.js';
import type { GcpAsset } from './cai-types.js';
import { parseAncestor } from './ancestors.js';
import { normalizeAssets } from './normalize.js';

/** Options of {@link buildSnapshot}. */
export interface SnapshotOptions {
  /** Instant stamped on every row and on the snapshot; defaults to now. */
  readonly observedAt?: string;
  /** Rows a collector already knows about (a denied or throttled read); `ok` rows are derived. */
  readonly coverage?: readonly Coverage[];
}

/**
 * One scope per project seen in the ancestry of the batch.
 *
 * A folder is not a scope: the engine's `Scope.account` is the billing and
 * naming boundary, which in Google Cloud is the project. Folders are part of
 * the tree, and Group By reaches them by walking it.
 *
 * @param assets - the discovered assets.
 * @returns the scope refs, ordered by project id so a snapshot is byte-stable.
 */
export const scopeRefs = (assets: readonly GcpAsset[]): readonly ScopeRef[] => {
  const projects = new Set<string>();
  for (const asset of assets) {
    for (const entry of asset.ancestors) {
      const parsed = parseAncestor(entry);
      if (parsed?.kind === 'project') projects.add(parsed.id);
    }
  }
  return Object.freeze(
    [...projects].sort().map((id) => ({ provider: PROVIDER_ID, externalId: id, name: id }) satisfies ScopeRef),
  );
};

const byService = (a: Coverage, b: Coverage): number => (a.service < b.service ? -1 : a.service > b.service ? 1 : 0);

/** One `ok` row per service actually normalised, plus whatever the collector reported. */
const coverageOf = (resources: readonly Resource[], reported: readonly Coverage[]): readonly Coverage[] => {
  const failed = new Set(reported.map((row) => row.service));
  const counts = new Map<string, number>();
  for (const resource of resources) counts.set(resource.service, (counts.get(resource.service) ?? 0) + 1);
  const ok = [...counts.entries()]
    .filter(([service]) => !failed.has(service))
    .map(([service, rows]) => ({ provider: PROVIDER_ID, service, status: 'ok' as const, rows }) satisfies Coverage);
  return Object.freeze([...ok, ...reported].sort(byService));
};

/**
 * Builds a complete snapshot from a set of CAI assets.
 *
 * @param assets - the assets of one discovery pass, as {@link import('./discovery.js').discover} returns them.
 * @param options - the instant to stamp and the coverage the collector already knows about.
 * @returns a `cloudmap.snapshot/v1` snapshot whose `id` is its content hash.
 */
export const buildSnapshot = async (assets: readonly GcpAsset[], options: SnapshotOptions = {}): Promise<Snapshot> => {
  const takenAt = options.observedAt ?? new Date().toISOString();
  const normalized = await normalizeAssets(assets, { observedAt: takenAt });
  // No edge is derived yet: `contains` comes from `parentId`, and CAI metadata
  // carries no reference this package can turn into a typed edge without a body.
  const relationships: readonly [] = [];
  const resources = applyContainment(normalized, buildContainment(normalized, relationships));
  return {
    schema: 'cloudmap.snapshot/v1',
    id: await contentHash({ resources, relationships: [...relationships] }),
    takenAt,
    kind: 'live',
    scopes: [...scopeRefs(assets)],
    coverage: [...coverageOf(resources, options.coverage ?? [])],
    resources,
    relationships: [...relationships],
    stats: computeStats(resources, [...relationships]),
  };
};
