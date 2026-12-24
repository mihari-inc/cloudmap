// SPDX-License-Identifier: MIT

/**
 * The browser runner.
 *
 * The host builds the `Worker`, because only the host's bundler can resolve the
 * worker entry: Vite rewrites `new URL()` only for path literals, so a bare
 * package specifier inside one resolves at runtime to `<origin>/@mihari/...` and
 * 404s. The two supported wirings are therefore
 *
 * ```ts
 * // Vite
 * import LayoutWorker from '@mihari/cloudmap/layout/worker?worker';
 * const runner = createWebRunner({ createWorker: () => new LayoutWorker() });
 *
 * // webpack 5, which does resolve bare specifiers inside new URL()
 * const runner = createWebRunner({
 *   createWorker: () => new Worker(new URL('@mihari/cloudmap/layout/worker', import.meta.url), { type: 'module' }),
 * });
 * ```
 *
 * `createInlineWebRunner` from `./layout/worker-inline` is the zero-config twin
 * for hosts with no bundler at all.
 */
import { CloudmapError } from '../errors.js';
import { E_LAYOUT_WORKER } from './types.js';
import type { ElkRunner } from './types.js';
import { DEFAULT_WORKER_TIMEOUT_MS, createWorkerRunner } from './worker-client.js';
import type { WorkerLike } from './worker-client.js';

/** Options of {@link createWebRunner}: exactly one of `worker` or `createWorker`. */
export interface WebRunnerOptions {
  /** An already-constructed worker. Use `createWorker` when you want it started lazily. */
  readonly worker?: WorkerLike;
  /** Builds the worker on first use; called at most once. */
  readonly createWorker?: () => WorkerLike;
  /** Milliseconds before a layout is abandoned (default 120 000). */
  readonly timeoutMs?: number;
}

/**
 * An {@link ElkRunner} that talks to a host-provided Web Worker running
 * `@mihari/cloudmap/layout/worker`.
 *
 * @throws CloudmapError `E_LAYOUT_WORKER` when neither `worker` nor `createWorker` is given.
 */
export const createWebRunner = (options: WebRunnerOptions): ElkRunner => {
  const { worker, createWorker } = options;
  if (worker === undefined && createWorker === undefined) {
    throw new CloudmapError(E_LAYOUT_WORKER, 'createWebRunner needs either a `worker` or a `createWorker` factory.');
  }
  return createWorkerRunner(() => worker ?? (createWorker as () => WorkerLike)(), options.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS);
};
