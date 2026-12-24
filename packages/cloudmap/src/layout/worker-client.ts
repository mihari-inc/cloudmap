// SPDX-License-Identifier: MIT

/**
 * The client half of the layout worker protocol, shared by the Node runner and
 * the Web runner so both speak exactly the same thing to `./layout/worker`:
 *
 * ```
 * -> { id, graph }
 * <- { id, ok: true, graph } | { id, ok: false, error }
 * ```
 *
 * Requests are correlated by id, so several layouts may be in flight on one
 * worker, and every request has a timeout - a worker that dies silently must not
 * leave a promise pending forever.
 */
import { CloudmapError } from '../errors.js';
import { E_LAYOUT_WORKER } from './types.js';
import type { ElkNode, ElkRunner } from './types.js';

/** The subset of the `Worker` interface this package uses. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(type: string, listener: (event: { data?: unknown; message?: string }) => void): void;
}

/** A request sent to the worker. */
export interface LayoutWorkerRequest {
  readonly id: number;
  readonly graph: ElkNode;
}

/** A reply sent back by the worker. */
export interface LayoutWorkerReply {
  readonly id: number;
  readonly ok: boolean;
  readonly graph?: ElkNode;
  readonly error?: string;
}

/** Default time a single layout may take before the runner gives up. */
export const DEFAULT_WORKER_TIMEOUT_MS = 120_000;

const isReply = (value: unknown): value is LayoutWorkerReply =>
  typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'number';

/**
 * Wraps a lazily created worker as an {@link ElkRunner}. The worker starts on the
 * first `run()` and lives until `dispose()`.
 */
export const createWorkerRunner = (createWorker: () => WorkerLike | Promise<WorkerLike>, timeoutMs = DEFAULT_WORKER_TIMEOUT_MS): ElkRunner => {
  const pending = new Map<number, { resolve: (graph: ElkNode) => void; reject: (error: unknown) => void }>();
  let worker: Promise<WorkerLike> | undefined;
  let nextId = 1;

  const failAll = (error: unknown): void => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };

  const start = async (): Promise<WorkerLike> => {
    const instance = await createWorker();
    instance.addEventListener('message', (event) => {
      if (!isReply(event.data)) return;
      const waiter = pending.get(event.data.id);
      pending.delete(event.data.id);
      if (waiter === undefined) return;
      if (event.data.ok && event.data.graph !== undefined) waiter.resolve(event.data.graph);
      else waiter.reject(new CloudmapError(E_LAYOUT_WORKER, event.data.error ?? 'The layout worker failed'));
    });
    instance.addEventListener('error', (event) => failAll(new CloudmapError(E_LAYOUT_WORKER, event.message ?? 'The layout worker crashed')));
    return instance;
  };

  return {
    run: async (graph) => {
      worker ??= start();
      const instance = await worker;
      const id = nextId++;
      return new Promise<ElkNode>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new CloudmapError(E_LAYOUT_WORKER, `Layout timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        pending.set(id, {
          resolve: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        const request: LayoutWorkerRequest = { id, graph };
        instance.postMessage(request);
      });
    },
    dispose: async () => {
      const instance = worker;
      worker = undefined;
      if (instance !== undefined) (await instance).terminate();
      failAll(new CloudmapError(E_LAYOUT_WORKER, 'The layout runner was disposed'));
    },
  };
};
