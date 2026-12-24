// SPDX-License-Identifier: MIT

/**
 * Azure Resource Graph throttling, which is a **quota**, not a status code.
 *
 * ARG budgets queries per user per five-second and per-hour window and reports
 * the state of that budget on every response, successful or not:
 *
 * ```
 * x-ms-user-quota-remaining: 12
 * x-ms-user-quota-resets-after: 00:00:05
 * ```
 *
 * When the budget runs out the service does *not* reliably answer `429`. It
 * answers `200` with a short — sometimes empty — page and no `$skipToken`. A
 * client that only reacts to `429` therefore reads that page as "the estate
 * ends here", stops paging, and pushes a topology that is silently missing
 * whatever came after the cut. Nothing errors; the map is just wrong.
 *
 * So the rule this module encodes is: **read the headers on every response and
 * pace off `remaining`, never off the status code alone.** `isThrottled` treats
 * an exhausted quota on a `200` exactly like a `429`, and `backoffDelayMs`
 * starts slowing down while there is still budget left, so a long paging run
 * glides into the window instead of hitting it head-on.
 */

/** Header carrying how many queries are left in the current window. */
export const QUOTA_REMAINING_HEADER = 'x-ms-user-quota-remaining';
/** Header carrying how long until the window refills, as `hh:mm:ss`. */
export const QUOTA_RESETS_HEADER = 'x-ms-user-quota-resets-after';

/** Remaining count at or below which the budget counts as spent. */
export const QUOTA_FLOOR = 0;

/**
 * Remaining count at which pacing begins. Above it a page costs nothing extra;
 * at or below it each page waits a slice of the reset window, so the last few
 * queries of a window are spread across it rather than fired back to back.
 */
export const QUOTA_RESERVE = 3;

/** Upper bound on a single wait, so a nonsense header cannot park a run for an hour. */
export const MAX_BACKOFF_MS = 60_000;

/** The throttling budget as ARG last reported it. */
export interface QuotaState {
  /** Queries left in the current window; may be reported as `0` or, defensively, below. */
  readonly remaining: number;
  /** Milliseconds until the window refills; `0` when ARG did not say. */
  readonly resetsAfterMs: number;
}

const RESET_PATTERN = /^(\d+):([0-5]\d):([0-5]\d)(?:\.\d+)?$/;

/** `hh:mm:ss` (optionally with a fraction) as milliseconds; `0` for anything else. */
const resetWindowMs = (raw: string | null): number => {
  const match = raw === null ? null : RESET_PATTERN.exec(raw.trim());
  if (match === null) return 0;
  const [hours, minutes, seconds] = [match[1], match[2], match[3]].map((part) => Number(part));
  if (hours === undefined || minutes === undefined || seconds === undefined) return 0;
  return (hours * 3_600 + minutes * 60 + seconds) * 1_000;
};

/**
 * Reads the quota headers of one ARG response.
 *
 * @param headers - response headers, as returned by `fetch`.
 * @returns the budget, or `undefined` when the response advertised none — which
 * is itself meaningful: with no signal the caller must not invent one.
 */
export const parseQuota = (headers: Headers): QuotaState | undefined => {
  const raw = headers.get(QUOTA_REMAINING_HEADER);
  if (raw === null) return undefined;
  const remaining = Number(raw);
  if (!Number.isFinite(remaining)) return undefined;
  return Object.freeze({ remaining, resetsAfterMs: resetWindowMs(headers.get(QUOTA_RESETS_HEADER)) });
};

/**
 * Whether the next request must wait, from the status code **and** the budget.
 *
 * @param status - HTTP status of the response just read.
 * @param quota - budget that response advertised, if any.
 * @returns `true` when the caller must back off before the next page.
 */
export const isThrottled = (status: number, quota: QuotaState | undefined): boolean =>
  status === 429 || (quota !== undefined && quota.remaining <= QUOTA_FLOOR);

/**
 * How long to wait before the next page.
 *
 * Exhausted budget waits the whole advertised window; inside the reserve the
 * wait is the window divided by the queries still available, which spreads the
 * tail of a window evenly instead of bunching it at the end.
 *
 * @param quota - budget the last response advertised, if any.
 * @returns milliseconds to wait, never negative and never above {@link MAX_BACKOFF_MS}.
 */
export const backoffDelayMs = (quota: QuotaState | undefined): number => {
  if (quota === undefined) return 0;
  const window = Math.min(Math.max(quota.resetsAfterMs, 0), MAX_BACKOFF_MS);
  if (quota.remaining <= QUOTA_FLOOR) return window;
  if (quota.remaining > QUOTA_RESERVE) return 0;
  // Still inside the reserve: pace the remaining queries across the window.
  return Math.floor(window / (quota.remaining + 1));
};
