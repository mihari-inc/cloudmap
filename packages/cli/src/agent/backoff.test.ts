// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FULL_INTERVAL_MIN,
  MAX_DELAY_MS,
  PENDING_DELAY_MS,
  backoffDelay,
  paceFor,
} from './backoff.js';

/** No jitter, so a test asserts the exact schedule instead of a range. */
const noJitter = { random: () => 0.5 };

describe('backoffDelay', () => {
  it('doubles per attempt and never exceeds the cap', () => {
    const delays = [1, 2, 3, 4, 20].map((attempt) => backoffDelay(attempt, { baseMs: 1000, ...noJitter }));
    expect(delays.slice(0, 4)).toEqual([1000, 2000, 4000, 8000]);
    expect(delays[4]).toBe(MAX_DELAY_MS);
  });

  it('spreads a fleet: the jitter moves the delay by at most ±20%', () => {
    const low = backoffDelay(3, { baseMs: 1000, random: () => 0 });
    const high = backoffDelay(3, { baseMs: 1000, random: () => 1 });
    expect(low).toBe(3200);
    expect(high).toBe(4800);
  });

  it('never exceeds the cap, jitter included', () => {
    expect(backoffDelay(20, { random: () => 1 })).toBe(MAX_DELAY_MS);
    expect(backoffDelay(20, { maxMs: 300_000, random: () => 1 })).toBe(300_000);
    expect(backoffDelay(20, { random: () => 0 })).toBe(0.8 * MAX_DELAY_MS);
  });

  it('treats attempt 0 as the first attempt', () => {
    expect(backoffDelay(0, { baseMs: 1000, ...noJitter })).toBe(1000);
  });
});

describe('paceFor', () => {
  it('uses the interval the server returned, not a local default', () => {
    const pace = paceFor({ scopeStatus: 'active', fullIntervalMin: 5 }, { attempt: 0, ...noJitter });
    expect(pace.delayMs).toBe(5 * 60_000);
    expect(pace.stop).toBe(false);
  });

  it('falls back to the documented default when the server sent no interval', () => {
    expect(paceFor({ scopeStatus: 'active' }, { attempt: 0, ...noJitter }).delayMs).toBe(DEFAULT_FULL_INTERVAL_MIN * 60_000);
  });

  it('backs a pending scope off instead of spinning', () => {
    const pace = paceFor({ scopeStatus: 'pending' }, { attempt: 0, ...noJitter });
    expect(pace.delayMs).toBe(PENDING_DELAY_MS);
    expect(pace.reason).toMatch(/pending/i);
  });

  it('honours retryAfterSec over every other pace', () => {
    const pace = paceFor({ scopeStatus: 'quota', fullIntervalMin: 60, retryAfterSec: 30 }, { attempt: 0, ...noJitter });
    expect(pace.delayMs).toBe(30_000);
  });

  it('keeps its interval under quota: the server truncates, it never refuses', () => {
    const pace = paceFor({ scopeStatus: 'quota', fullIntervalMin: 15 }, { attempt: 0, ...noJitter });
    expect(pace.delayMs).toBe(15 * 60_000);
    expect(pace.stop).toBe(false);
  });

  it('stops on a disabled scope', () => {
    const pace = paceFor({ scopeStatus: 'disabled' }, { attempt: 0, ...noJitter });
    expect(pace.stop).toBe(true);
    expect(pace.reason).toMatch(/disabled/i);
  });

  it('backs off after a failure instead of using the interval', () => {
    const pace = paceFor({ scopeStatus: 'active', fullIntervalMin: 60 }, { attempt: 2, baseMs: 1000, ...noJitter });
    expect(pace.delayMs).toBe(2000);
    expect(pace.reason).toMatch(/retry/i);
  });
});
