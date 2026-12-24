// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { createSemaphore } from './semaphore.js';

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('createSemaphore', () => {
  it('never runs more than the limit at once', async () => {
    const semaphore = createSemaphore(2);
    const state = { running: 0, peak: 0 };
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const tasks = gates.map((gate) =>
      semaphore.run(async () => {
        state.running += 1;
        state.peak = Math.max(state.peak, state.running);
        await gate.promise;
        state.running -= 1;
        return state.peak;
      }),
    );
    for (const gate of gates) gate.resolve();
    await Promise.all(tasks);
    expect(state.peak).toBe(2);
  });

  it('returns each task result and releases a slot when a task throws', async () => {
    const semaphore = createSemaphore(1);
    await expect(semaphore.run(async () => 'a')).resolves.toBe('a');
    await expect(semaphore.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(semaphore.run(async () => 'b')).resolves.toBe('b');
  });

  it('runs everything sequentially at limit 1, in submission order', async () => {
    const semaphore = createSemaphore(1);
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((n) => semaphore.run(async () => void order.push(n))));
    expect(order).toEqual([1, 2, 3]);
  });

  it('treats a limit below one as one', async () => {
    const semaphore = createSemaphore(0);
    await expect(semaphore.run(async () => 'ok')).resolves.toBe('ok');
  });
});
