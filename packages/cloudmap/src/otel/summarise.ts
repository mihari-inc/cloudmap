// SPDX-License-Identifier: MIT

/**
 * Signal presence per resource for the coverage overlay.
 *
 * An observation is "this signal was seen, and its entity links to these
 * resources". Presence is aggregated by **resource id** only: an observation
 * with no link is counted as unlinked for its signal and never attributed to
 * a resource by name, so a service called `web` never lights up a resource
 * called `web` unless a linking rule (or an explicit link) said so.
 */
import type { EntityLink } from '../model/entity.js';
import type { Confidence } from '../model/relationship.js';
import type { SignalKind } from './types.js';
import { SIGNAL_KINDS } from './types.js';

export { SIGNAL_KINDS };
export type { SignalKind };

/** One signal seen for one entity, with the links the batch linker resolved for it. */
export interface SignalObservation {
  readonly signal: SignalKind;
  readonly links: readonly EntityLink[];
  /** Rows behind the observation; absent or non-positive counts as one. */
  readonly count?: number;
  /** ISO-8601; the latest one wins. */
  readonly lastSeenAt?: string;
}

/** Presence of one signal on one resource. */
export interface SignalStat {
  readonly count: number;
  /** The best confidence among the links that contributed. */
  readonly confidence: Confidence;
  readonly lastSeenAt?: string;
}

export type SignalPresence = Readonly<Partial<Record<SignalKind, SignalStat>>>;

/** Presence per resource id, plus the observations no rule could attribute. */
export interface SignalPresenceSummary {
  readonly byResource: Readonly<Record<string, SignalPresence>>;
  readonly unlinked: Readonly<Record<SignalKind, number>>;
}

/** Explicit links outrank everything; an identity match outranks a name heuristic. */
const CONFIDENCE_RANK: Readonly<Record<Confidence, number>> = Object.freeze({ declared: 3, authoritative: 2, inferred: 1 });

const better = (a: Confidence, b: Confidence): Confidence => (CONFIDENCE_RANK[a] >= CONFIDENCE_RANK[b] ? a : b);

const later = (a: string | undefined, b: string | undefined): string | undefined =>
  a === undefined ? b : b === undefined ? a : a > b ? a : b;

const weightOf = (count: number | undefined): number => (count !== undefined && count > 0 ? count : 1);

const merge = (current: SignalStat | undefined, observation: SignalObservation, link: EntityLink): SignalStat => {
  const lastSeenAt = later(current?.lastSeenAt, observation.lastSeenAt);
  return {
    count: (current?.count ?? 0) + weightOf(observation.count),
    confidence: current === undefined ? link.confidence : better(current.confidence, link.confidence),
    ...(lastSeenAt === undefined ? {} : { lastSeenAt }),
  };
};

const emptyUnlinked = (): Record<SignalKind, number> => ({ logs: 0, traces: 0, metrics: 0, errors: 0 });

type Draft = Map<string, Partial<Record<SignalKind, SignalStat>>>;

/** Local accumulator: the map never escapes before it is frozen into the summary. */
const apply = (draft: Draft, observation: SignalObservation): void => {
  for (const link of observation.links) {
    const cell = draft.get(link.resourceId) ?? {};
    draft.set(link.resourceId, { ...cell, [observation.signal]: merge(cell[observation.signal], observation, link) });
  }
};

/** Aggregates observations into presence per resource id; inputs are never modified. */
export const summariseSignalPresence = (observations: readonly SignalObservation[]): SignalPresenceSummary => {
  const draft: Draft = new Map();
  const unlinked = emptyUnlinked();
  for (const observation of observations) {
    if (observation.links.length === 0) unlinked[observation.signal] += weightOf(observation.count);
    else apply(draft, observation);
  }
  return Object.freeze({
    byResource: Object.freeze(Object.fromEntries([...draft.entries()].map(([id, cell]) => [id, Object.freeze({ ...cell })]))),
    unlinked: Object.freeze(unlinked),
  });
};

/** `X / Y` of one signal over the resource ids in scope (each id counted once). */
export const signalCoverage = (
  summary: SignalPresenceSummary,
  resourceIds: readonly string[],
  signal: SignalKind,
): { readonly covered: number; readonly total: number } => {
  const ids = new Set(resourceIds);
  const covered = [...ids].filter((id) => summary.byResource[id]?.[signal] !== undefined).length;
  return Object.freeze({ covered, total: ids.size });
};
