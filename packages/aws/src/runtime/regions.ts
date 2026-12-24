// SPDX-License-Identifier: MIT

/**
 * The region loop: bounded, deterministic and resumable.
 *
 * Bounded, because a scan that fans out over every enabled region of a large
 * account cannot be allowed to grow without limit inside one Lambda invocation
 * (05-PKG P5-PKG-1: a 15-minute cap). Deterministic, because the order decides
 * which regions a bounded run covers. Resumable, because the next run continues
 * after {@link RegionPlan.resumeAfter} instead of starting over.
 */

/** Inputs of {@link planRegions}. */
export interface RegionPlanInput {
  /** Regions the account can use, from `ec2:DescribeRegions`. */
  readonly available: readonly string[];
  /** `--regions`; when given, only these are scanned. */
  readonly requested?: readonly string[];
  /** Last region a previous run finished; the plan starts after it. */
  readonly resumeAfter?: string;
  /** Ceiling on the number of regions this run visits. */
  readonly maxRegions?: number;
}

/** A bounded, ordered slice of the region list. */
export interface RegionPlan {
  /** Regions to scan, in order. */
  readonly regions: readonly string[];
  /** Requested regions the account cannot see; reported, never scanned. */
  readonly unavailable: readonly string[];
  /** `true` when the ceiling cut the list short. */
  readonly truncated: boolean;
  /** The region to resume after next time; set only when `truncated`. */
  readonly resumeAfter?: string;
}

const normalise = (regions: readonly string[]): readonly string[] =>
  Array.from(new Set(regions.filter((region) => region !== ''))).sort();

/**
 * Builds the region plan of one run.
 *
 * @param input - see {@link RegionPlanInput}.
 * @returns the ordered slice to scan plus what was left out and why.
 */
export const planRegions = (input: RegionPlanInput): RegionPlan => {
  const available = normalise(input.available);
  const requested = input.requested === undefined ? undefined : normalise(input.requested);
  const unavailable = requested === undefined ? [] : requested.filter((region) => !available.includes(region));
  const selected = requested === undefined ? available : available.filter((region) => requested.includes(region));
  const resumeIndex = input.resumeAfter === undefined ? -1 : selected.indexOf(input.resumeAfter);
  const remaining = selected.slice(resumeIndex + 1);
  const limit = input.maxRegions === undefined ? remaining.length : Math.max(0, Math.floor(input.maxRegions));
  const regions = remaining.slice(0, limit);
  const truncated = regions.length < remaining.length;
  const last = regions.at(-1);
  return Object.freeze({
    regions: Object.freeze(regions),
    unavailable: Object.freeze(unavailable),
    truncated,
    ...(truncated && last !== undefined ? { resumeAfter: last } : {}),
  });
};
