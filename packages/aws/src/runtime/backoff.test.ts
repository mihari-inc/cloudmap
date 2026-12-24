// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_MAX_ATTEMPTS, MAX_BACKOFF_MS, backoffDelayMs, withRetry } from './backoff.js';

const throttling = (): Error => Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
const denied = (): Error => Object.assign(new Error('no'), { name: 'AccessDenied' });

describe('backoffDelayMs', () => {
  it('uses the 1 s throttling base and the 50 ms transient base', () => {
    expect(backoffDelayMs(1, 'throttled', () => 1)).toBe(1000);
    expect(backoffDelayMs(1, 'timeout', () => 1)).toBe(50);
  });

  it('doubles per attempt', () => {
    expect(backoffDelayMs(2, 'throttled', () => 1)).toBe(2000);
    expect(backoffDelayMs(3, 'throttled', () => 1)).toBe(4000);
  });

  it('caps at 20 s', () => {
    expect(backoffDelayMs(20, 'throttled', () => 1)).toBe(MAX_BACKOFF_MS);
  });

  it('applies full jitter, so the delay is a random fraction of the ceiling', () => {
    expect(backoffDelayMs(3, 'throttled', () => 0)).toBe(0);
    expect(backoffDelayMs(3, 'throttled', () => 0.5)).toBe(2000);
  });

  it('never returns a negative or fractional delay', () => {
    const delays = Array.from({ length: 50 }, (_, i) => backoffDelayMs((i % 8) + 1, 'throttled', Math.random));
    expect(delays.every((d) => Number.isInteger(d) && d >= 0 && d <= MAX_BACKOFF_MS)).toBe(true);
  });
});

describe('withRetry', () => {
  it('returns the first successful result without sleeping', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(withRetry(async () => 'ok', { sleep })).resolves.toBe('ok');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries a throttling response and then succeeds', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const call = vi.fn<() => Promise<string>>();
    call.mockRejectedValueOnce(throttling()).mockRejectedValueOnce(throttling()).mockResolvedValue('page');
    await expect(withRetry(call, { sleep, random: () => 1 })).resolves.toBe('page');
    expect(call).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000]);
  });

  it('never retries an AccessDenied and rethrows it at once', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const call = vi.fn<() => Promise<string>>().mockRejectedValue(denied());
    await expect(withRetry(call, { sleep })).rejects.toThrow('no');
    expect(call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('gives up after maxAttempts and rethrows the last error', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const call = vi.fn<() => Promise<string>>().mockRejectedValue(throttling());
    await expect(withRetry(call, { sleep, random: () => 1 })).rejects.toThrow('Rate exceeded');
    expect(call).toHaveBeenCalledTimes(DEFAULT_MAX_ATTEMPTS);
    expect(sleep).toHaveBeenCalledTimes(DEFAULT_MAX_ATTEMPTS - 1);
  });

  it('stops immediately when the signal is already aborted', async () => {
    const call = vi.fn<() => Promise<string>>().mockResolvedValue('never');
    await expect(withRetry(call, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it('stops retrying once the signal aborts between attempts', async () => {
    const controller = new AbortController();
    const sleep = vi.fn(async (_ms: number) => {
      controller.abort();
    });
    const call = vi.fn<() => Promise<string>>().mockRejectedValue(throttling());
    await expect(withRetry(call, { sleep, signal: controller.signal, random: () => 1 })).rejects.toThrow();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
