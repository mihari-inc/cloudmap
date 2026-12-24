// SPDX-License-Identifier: MIT

/**
 * Bounded concurrency, in-house so the package adds no dependency for it
 * (05-TECH-DOC.md §11.1: 4 regions × 3 services). A waiting task is queued and
 * resumed in submission order, and a slot is released whether the task resolved
 * or threw.
 */

/** A fixed number of slots shared by asynchronous tasks. */
export interface Semaphore {
  /** Runs `task` once a slot is free; resolves or rejects with the task's outcome. */
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Slots the semaphore was created with. */
  readonly limit: number;
}

/**
 * Creates a semaphore.
 *
 * @param limit - maximum number of concurrent tasks; values below one behave as one.
 * @returns the semaphore.
 */
export const createSemaphore = (limit: number): Semaphore => {
  const slots = Math.max(1, Math.floor(limit));
  const waiting: (() => void)[] = [];
  const state = { active: 0 };

  const release = (): void => {
    state.active -= 1;
    const next = waiting.shift();
    if (next !== undefined) next();
  };

  const acquire = async (): Promise<void> => {
    if (state.active < slots) {
      state.active += 1;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
    state.active += 1;
  };

  return Object.freeze({
    limit: slots,
    run: async <T>(task: () => Promise<T>): Promise<T> => {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
  });
};
