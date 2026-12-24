// SPDX-License-Identifier: MIT

/**
 * Retry with full-jitter exponential backoff, matching the SDK's `standard`
 * retry mode as 05-TECH-DOC.md §11.1 pins it: five attempts, a 50 ms base for
 * transient failures, a 1 s base for throttling and a 20 s ceiling.
 *
 * Only throttling and timeouts are retried. An `AccessDenied` is a permanent
 * answer: retrying it wastes the region's throttling budget and delays the
 * coverage row the operator needs to see.
 *
 * `sleep` and `random` are injected so the tests assert the delays without
 * waiting for them.
 */
import { classifyFailure, isRetryable } from './coverage.js';

/** Attempts including the first call (SDK `maxAttempts: 5`). */
export const DEFAULT_MAX_ATTEMPTS = 5;

/** Ceiling of one backoff delay. */
export const MAX_BACKOFF_MS = 20_000;

/** Base delay for a throttling response. */
export const THROTTLING_BASE_MS = 1_000;

/** Base delay for a transient failure (timeout, connection reset). */
export const TRANSIENT_BASE_MS = 50;

const baseOf = (status: 'throttled' | 'timeout'): number =>
  status === 'throttled' ? THROTTLING_BASE_MS : TRANSIENT_BASE_MS;

/**
 * Delay before attempt `attempt + 1`, with full jitter.
 *
 * @param attempt - 1 for the delay after the first failure.
 * @param status - which base to use.
 * @param random - source of the jitter, in `[0, 1]`.
 * @returns whole milliseconds in `[0, min(base · 2^(attempt-1), 20 s)]`.
 */
export const backoffDelayMs = (attempt: number, status: 'throttled' | 'timeout', random: () => number): number => {
  const ceiling = Math.min(baseOf(status) * 2 ** Math.max(0, attempt - 1), MAX_BACKOFF_MS);
  return Math.max(0, Math.min(MAX_BACKOFF_MS, Math.floor(ceiling * random())));
};

/** Sleeps `ms`, resolving early is never required — the signal is checked around it. */
const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Knobs of {@link withRetry}; everything has a production default. */
export interface RetryOptions {
  /** Attempts including the first; defaults to {@link DEFAULT_MAX_ATTEMPTS}. */
  readonly maxAttempts?: number;
  /** Aborts the loop between attempts. */
  readonly signal?: AbortSignal;
  /** Injected in tests so no test waits for a real delay. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Injected in tests to make the jitter deterministic. */
  readonly random?: () => number;
  /** Called before each sleep, for progress reporting. */
  readonly onRetry?: (info: { readonly attempt: number; readonly delayMs: number; readonly reason: string }) => void;
}

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
};

/**
 * Runs `call`, retrying throttling and timeouts with jittered backoff.
 *
 * @param call - the request to make; invoked once per attempt.
 * @param options - see {@link RetryOptions}.
 * @returns the first successful result.
 * @throws the last error when every attempt failed, or a non-retryable error at once.
 */
export const withRetry = async <T>(call: () => Promise<T>, options: RetryOptions = {}): Promise<T> => {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const attempt = async (index: number): Promise<T> => {
    throwIfAborted(options.signal);
    try {
      return await call();
    } catch (error) {
      const { status, reason } = classifyFailure(error);
      if (index >= maxAttempts || !isRetryable(status)) throw error;
      const delayMs = backoffDelayMs(index, status === 'throttled' ? 'throttled' : 'timeout', random);
      options.onRetry?.({ attempt: index, delayMs, reason });
      await sleep(delayMs);
      throwIfAborted(options.signal);
      return attempt(index + 1);
    }
  };
  return attempt(1);
};
