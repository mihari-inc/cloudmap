// SPDX-License-Identifier: MIT

/**
 * Server-side back-pressure, applied before anything is signed.
 *
 * The `202` configuration carries a resource cap and a list of kinds the server
 * does not want. Both are honoured here rather than left to the server to
 * enforce: a snapshot the server would truncate anyway is bytes the customer
 * paid to compress, sign and upload. The truncation is deterministic (lowest
 * resource ids first), so two agents holding the same estate send the same
 * document, and it is recorded in `coverage[]` — a truncated map says it is
 * truncated instead of looking complete.
 */
import { computeStats, contentHash } from '@mihari/cloudmap';
import type { Coverage, ProviderId, Relationship, Resource, Snapshot } from '@mihari/cloudmap';

/** The two limits the server's configuration may carry. */
export interface ServerLimits {
  readonly maxResources?: number | undefined;
  readonly excludedKinds?: readonly string[] | undefined;
}

/** A snapshot after the limits were applied, with what they cost. */
export interface LimitedSnapshot {
  readonly snapshot: Snapshot;
  /** Resources removed by `maxResources`. */
  readonly dropped: number;
  /** Resources removed by `excludedKinds`. */
  readonly excluded: number;
  /** Relationships removed because one of their ends went. */
  readonly detached: number;
}

const byId = (a: Resource, b: Resource): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const truncationRow = (provider: ProviderId, kept: number, total: number): Coverage => ({
  provider,
  service: 'agent',
  status: 'truncated',
  rows: kept,
  error: `maxResources: the server accepts ${String(kept)} of ${String(total)} resources on this scope`,
});

const keptRelationships = (relationships: readonly Relationship[], kept: ReadonlySet<string>): Relationship[] =>
  relationships.filter((relationship) => kept.has(relationship.from) && kept.has(relationship.to));

/**
 * Applies the server's limits to a snapshot.
 *
 * @param snapshot - the snapshot discovery produced.
 * @param limits - `maxResources` and `excludedKinds` from the server configuration.
 * @returns the snapshot to push — the input itself when nothing had to go — with
 *   its `stats` recomputed and its `id` re-derived, so `id === contentHash` holds.
 */
export const applyServerLimits = async (snapshot: Snapshot, limits: ServerLimits): Promise<LimitedSnapshot> => {
  const excludedKinds = new Set(limits.excludedKinds ?? []);
  const included = excludedKinds.size === 0 ? snapshot.resources : snapshot.resources.filter((r) => !excludedKinds.has(r.kind));
  const cap = limits.maxResources;
  const capped = cap === undefined || included.length <= cap ? included : [...included].sort(byId).slice(0, cap);

  const excluded = snapshot.resources.length - included.length;
  const dropped = included.length - capped.length;
  if (excluded === 0 && dropped === 0) return { snapshot, dropped: 0, excluded: 0, detached: 0 };

  const kept = new Set(capped.map((resource) => resource.id));
  const relationships = keptRelationships(snapshot.relationships, kept);
  const coverage = dropped === 0 ? snapshot.coverage : [...snapshot.coverage, truncationRow(snapshot.scopes[0]?.provider ?? 'aws', capped.length, included.length)];
  const next: Snapshot = {
    ...snapshot,
    coverage,
    resources: capped,
    relationships,
    stats: computeStats(capped, relationships),
    id: await contentHash({ resources: capped, relationships }),
  };
  return { snapshot: next, dropped, excluded, detached: snapshot.relationships.length - relationships.length };
};
