// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { QUOTA_FLOOR, QUOTA_RESERVE, backoffDelayMs, isThrottled, parseQuota } from './quota.js';

/** Header bags as the ARG REST endpoint returns them: lower-cased keys, string values. */
const headers = (bag: Record<string, string>): Headers => new Headers(bag);

describe('parseQuota', () => {
  it('reads the remaining count and the reset window ARG advertises', () => {
    const quota = parseQuota(headers({ 'x-ms-user-quota-remaining': '12', 'x-ms-user-quota-resets-after': '00:00:05' }));
    expect(quota).toEqual({ remaining: 12, resetsAfterMs: 5_000 });
  });

  it('reads an hour-scale reset window', () => {
    expect(parseQuota(headers({ 'x-ms-user-quota-remaining': '0', 'x-ms-user-quota-resets-after': '01:02:03' }))?.resetsAfterMs).toBe(3_723_000);
  });

  it('returns undefined when the response carries no quota headers', () => {
    expect(parseQuota(headers({ 'content-type': 'application/json' }))).toBeUndefined();
  });

  it('ignores a malformed reset window rather than waiting a NaN', () => {
    expect(parseQuota(headers({ 'x-ms-user-quota-remaining': '3', 'x-ms-user-quota-resets-after': 'soon' }))).toEqual({ remaining: 3, resetsAfterMs: 0 });
  });
});

describe('backoffDelayMs', () => {
  it('does not wait while the quota is comfortable', () => {
    expect(backoffDelayMs({ remaining: 12, resetsAfterMs: 5_000 })).toBe(0);
  });

  it('waits the whole reset window once the quota is exhausted on a 200', () => {
    // THE TRAP: ARG answers 200 with an empty page when the quota is spent.
    // A client that only reacts to 429 stops paging here and truncates the estate.
    expect(backoffDelayMs({ remaining: 0, resetsAfterMs: 5_000 })).toBe(5_000);
  });

  it('waits a proportional slice inside the reserve so the window is not hit head-on', () => {
    const delay = backoffDelayMs({ remaining: QUOTA_RESERVE, resetsAfterMs: 10_000 });
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThan(10_000);
  });

  it('never returns a negative delay for a negative remaining', () => {
    expect(backoffDelayMs({ remaining: -1, resetsAfterMs: 4_000 })).toBe(4_000);
  });

  it('waits nothing when the quota is spent but the window is unknown', () => {
    expect(backoffDelayMs({ remaining: QUOTA_FLOOR, resetsAfterMs: 0 })).toBe(0);
  });

  it('waits nothing when there is no quota information at all', () => {
    expect(backoffDelayMs(undefined)).toBe(0);
  });
});

describe('isThrottled', () => {
  it('treats an exhausted quota as throttled even on a 200', () => {
    expect(isThrottled(200, { remaining: 0, resetsAfterMs: 5_000 })).toBe(true);
  });

  it('treats 429 as throttled whatever the headers say', () => {
    expect(isThrottled(429, undefined)).toBe(true);
  });

  it('treats a healthy 200 as not throttled', () => {
    expect(isThrottled(200, { remaining: 9, resetsAfterMs: 1_000 })).toBe(false);
  });
});
