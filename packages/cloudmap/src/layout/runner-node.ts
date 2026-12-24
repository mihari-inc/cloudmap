// SPDX-License-Identifier: MIT

/**
 * Node runners.
 *
 * Nothing in here may be reachable from the Web Worker entry: it is the file that
 * owns `node:fs` and the `web-worker` shim, and a browser bundle that pulls it has
 * to externalise a Node builtin. `loadElk` therefore lives in `./elk-engine.ts`,
 * which both this file and `./worker.ts` import.
 *
 * {@link createInProcessRunner} loads `elkjs` lazily and lays out on the calling
 * thread - what the CLI, the tests and any short synchronous job want.
 * {@link createNodeRunner} runs the very same worker entry (`./layout/worker`) on
 * `worker_threads` through the `web-worker` shim, so a long layout never blocks a
 * server's event loop.
 *
 * Both are lazy on purpose: nothing Node-specific is imported until a runner is
 * actually created, so `./layout` stays importable in a browser bundle.
 */
import { CloudmapError } from '../errors.js';
import { loadElk } from './elk-engine.js';
import type { ElkApi } from './elk-engine.js';
import { DEFAULT_WORKER_TIMEOUT_MS, createWorkerRunner } from './worker-client.js';
import type { WorkerLike } from './worker-client.js';
import { E_LAYOUT_WORKER } from './types.js';
import type { ElkRunner } from './types.js';

/** An {@link ElkRunner} that lays out on the calling thread. Works in Node and in a browser. */
export const createInProcessRunner = (): ElkRunner => {
  let engine: Promise<ElkApi> | undefined;
  return {
    run: async (graph) => {
      engine ??= loadElk().then((Elk) => new Elk());
      return (await engine).layout(graph);
    },
  };
};

/** Options of {@link createNodeRunner}. */
export interface NodeRunnerOptions {
  /** Overrides the worker module URL. Defaults to the built `./layout/worker` entry. */
  readonly workerUrl?: URL | string;
  /** Milliseconds before a layout is abandoned (default 120 000). */
  readonly timeoutMs?: number;
}

/**
 * Candidate URLs of the worker entry: the built artefact first, then the source layout.
 *
 * Built from an array rather than two `new URL('./literal', import.meta.url)` calls on
 * purpose: Vite rewrites that literal form into an asset reference and warns that the
 * file does not exist at build time, in every browser bundle of `./layout`. Only Node
 * ever runs this, so the URL is resolved at run time instead.
 */
const WORKER_FILES: readonly string[] = Object.freeze(['./layout-worker.js', './worker.js']);
const workerCandidates = (): readonly URL[] => WORKER_FILES.map((file) => new URL(file, import.meta.url));

const resolveWorkerUrl = async (override: URL | string | undefined): Promise<URL> => {
  if (override !== undefined) return typeof override === 'string' ? new URL(override) : override;
  const { existsSync } = await import('node:fs');
  const found = workerCandidates().find((url) => url.protocol === 'file:' && existsSync(url));
  const [fallback] = workerCandidates();
  return found ?? (fallback as URL);
};

/**
 * An {@link ElkRunner} backed by one `worker_threads` worker, spawned through the
 * `web-worker` shim so the worker entry is the very same ESM module a browser
 * loads. Use it wherever a long layout must not block the event loop.
 */
export const createNodeRunner = (options: NodeRunnerOptions = {}): ElkRunner =>
  createWorkerRunner(async () => {
    const url = await resolveWorkerUrl(options.workerUrl);
    const module: unknown = await import('web-worker');
    const Ctor = (module as { default?: unknown }).default;
    if (typeof Ctor !== 'function') throw new CloudmapError(E_LAYOUT_WORKER, 'web-worker did not export a constructor');
    return new (Ctor as new (url: URL, opts: { type: string }) => WorkerLike)(url, { type: 'module' });
  }, options.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS);
