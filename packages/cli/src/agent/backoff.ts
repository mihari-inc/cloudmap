// SPDX-License-Identifier: MIT

/**
 * How fast the agent is allowed to come back.
 *
 * Two rules, both server-driven. A **successful** cycle waits the interval the
 * server returned in its `202` configuration — the only back-pressure mechanism
 * of the protocol — and a **failed** one waits a jittered exponential back-off,
 * so a fleet that all lost the endpoint at once does not return in lockstep.
 * A `pending` scope waits without discovering anything: an unapproved agent
 * that kept scanning would burn a customer's API budget for nothing.
 */
import type { AgentConfig, ScopeStatus } from '@mihari/cloudmap/protocol';

/** Interval used when the server returned none. */
export const DEFAULT_FULL_INTERVAL_MIN = 60;
/** First back-off step after a failure. */
export const DEFAULT_BASE_DELAY_MS = 1_000;
/** Ceiling of the failure back-off. A server-sent interval is never capped: only the server decides how rare a push may be. */
export const MAX_DELAY_MS = 15 * 60_000;
/** How long an agent waits before it asks again whether its `pending` scope was approved. */
export const PENDING_DELAY_MS = 60_000;
/** Fraction of the delay the jitter may add or remove. */
export const JITTER_RATIO = 0.2;

const MS_PER_MIN = 60_000;
const MS_PER_SEC = 1_000;

/** Knobs of {@link backoffDelay}; `random` is injected so a test asserts an exact schedule. */
export interface BackoffOptions {
  readonly baseMs?: number;
  readonly maxMs?: number;
  readonly random?: () => number;
}

/** Applies ±{@link JITTER_RATIO} around `delay`, deterministically for a given `random`. */
const jitter = (delay: number, random: () => number): number =>
  Math.round(delay * (1 + JITTER_RATIO * (2 * random() - 1)));

/**
 * Jittered exponential back-off.
 *
 * @param attempt - consecutive failures so far; 0 and 1 both mean "first retry".
 * @param options - base step, ceiling and the random source.
 * @returns the delay in milliseconds, never above the ceiling, jitter included.
 */
export const backoffDelay = (attempt: number, options: BackoffOptions = {}): number => {
  const base = options.baseMs ?? DEFAULT_BASE_DELAY_MS;
  const max = options.maxMs ?? MAX_DELAY_MS;
  const steps = Math.max(0, Math.trunc(attempt) - 1);
  const raw = Math.min(base * 2 ** steps, max);
  return Math.min(jitter(raw, options.random ?? Math.random), max);
};

/** What the loop does next. */
export interface Pacing {
  /** Milliseconds to wait before the next cycle. */
  readonly delayMs: number;
  /** `true` when the agent must exit instead of waiting. */
  readonly stop: boolean;
  /** One line for the operator, printed before the wait. */
  readonly reason: string;
}

/** Input of {@link paceFor}. */
export interface PacingOptions extends BackoffOptions {
  /** Consecutive failures so far; 0 after a cycle that worked. */
  readonly attempt: number;
}

/** The wait between two pushes the server takes: its own interval, or the documented default. */
export const intervalOf = (config: Partial<AgentConfig>): number => (config.fullIntervalMin ?? DEFAULT_FULL_INTERVAL_MIN) * MS_PER_MIN;

const STOPPED: ReadonlySet<ScopeStatus> = new Set<ScopeStatus>(['disabled']);

/**
 * Decides the next wait from the server's configuration and the failure count.
 *
 * `retryAfterSec` wins over everything, a `disabled` scope stops the agent, a
 * `pending` one waits without discovering, a failure backs off, and anything
 * else waits the server's own interval.
 *
 * @param config - the configuration the server last returned (possibly partial).
 * @param options - the consecutive-failure count and the back-off knobs.
 * @returns the pacing decision.
 */
export const paceFor = (config: Partial<AgentConfig>, options: PacingOptions): Pacing => {
  const status = config.scopeStatus;
  if (status !== undefined && STOPPED.has(status)) {
    return { delayMs: 0, stop: true, reason: `scope disabled: ${config.reason ?? 'every push is refused'}` };
  }
  if (config.retryAfterSec !== undefined) {
    return { delayMs: config.retryAfterSec * MS_PER_SEC, stop: false, reason: `server asked for ${String(config.retryAfterSec)}s` };
  }
  if (status === 'pending') {
    return { delayMs: PENDING_DELAY_MS, stop: false, reason: 'scope pending approval; asking again without discovering' };
  }
  if (options.attempt > 0) {
    return { delayMs: backoffDelay(options.attempt, options), stop: false, reason: `retry ${String(options.attempt)} after a failure` };
  }
  return { delayMs: intervalOf(config), stop: false, reason: 'server interval' };
};
