// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/layout/worker-inline` - the browser runner for a page with no
 * bundler at all.
 *
 * It builds a `Blob` URL for a tiny ESM module that imports the real worker entry by
 * absolute URL, so a page with no build step (a playground, a static viewer) still
 * gets layout off the main thread. The elkjs GWT build behind that import is over
 * 1 MB before gzip, which is why this is opt-in and never the default: a host with a
 * bundler should use `createWebRunner({ createWorker })` instead.
 *
 * **It is not configuration-free, and used to be silently broken because of it.** The
 * worker entry reaches elkjs through the bare specifier `elkjs/lib/elk.bundled.js` -
 * exactly what a bundler needs in order to inline the engine, and exactly what a
 * browser cannot resolve on its own. Loading the worker straight from a URL therefore
 * threw on the first layout. So this runner takes two URLs: `moduleUrl` for the worker
 * and `elkUrl` for the engine, both served by the host (the engine makes no outbound
 * call - docs/egress.md - so neither may point at a CDN you do not control). `elkUrl`
 * travels to the worker through a `globalThis` property, set by the Blob preamble
 * before it dynamically imports the worker module. Omit it only when the page carries
 * an import map that resolves the bare specifier.
 */
import { CloudmapError } from '../errors.js';
import { ELK_URL_GLOBAL } from './elk-engine.js';
import { createWebRunner } from './runner-web.js';
import { E_LAYOUT_WORKER } from './types.js';
import type { ElkRunner } from './types.js';
import type { WorkerLike } from './worker-client.js';

/** Options of {@link createInlineWebRunner}. */
export interface InlineWebRunnerOptions {
  /** URL of the worker module; defaults to `./layout-worker.js` next to this file. */
  readonly moduleUrl?: URL | string;
  /**
   * URL of the elkjs bundle (`elkjs/lib/elk.bundled.js`), served by the host. Without
   * it the worker falls back to the bare specifier, which resolves only under an
   * import map.
   */
  readonly elkUrl?: URL | string;
  /** Complete worker source to inline instead of importing the module. */
  readonly source?: string;
  readonly timeoutMs?: number;
}

/**
 * The ESM module put into the Blob.
 *
 * Two race conditions shaped every line of it, and both were invisible until a browser
 * actually ran the thing:
 *
 * 1. The engine URL must be on `globalThis` BEFORE the worker module evaluates, so the
 *    import is dynamic - a static one is hoisted above the assignment.
 * 2. There must be no TOP-LEVEL await. Chromium drops a message posted to a module
 *    worker while it is still awaiting one, and the first layout is the only message a
 *    playground ever sends: it vanished and surfaced two minutes later as a timeout. So
 *    the module finishes evaluating synchronously, having registered a listener that
 *    parks early requests; the import's continuation replays them into the real handler
 *    `serveLayoutWorker` installed, and answers them with an error if it never arrives.
 *
 * A replayed request the live handler had already seen would be answered twice, which is
 * harmless: the client deletes a pending id on the first reply and ignores the second.
 */
export const inlineWorkerSource = (moduleUrl: URL | string, elkUrl?: URL | string): string => {
  const module = JSON.stringify(String(moduleUrl));
  const preamble = elkUrl === undefined ? '' : `globalThis[${JSON.stringify(ELK_URL_GLOBAL)}] = ${JSON.stringify(String(elkUrl))};\n`;
  return `${preamble}let failure;
const early = [];
const onMessage = (event) => {
  if (failure === undefined) early.push(event.data);
  else self.postMessage({ id: event.data && event.data.id, ok: false, error: failure });
};
self.addEventListener("message", onMessage);
import(${module}).then(
  () => {
    self.removeEventListener("message", onMessage);
    for (const data of early) self.dispatchEvent(new MessageEvent("message", { data }));
    early.length = 0;
  },
  (error) => {
    failure = "the layout worker module " + ${module} + " could not be loaded: " + String((error && error.message) || error);
    for (const data of early) self.postMessage({ id: data && data.id, ok: false, error: failure });
    early.length = 0;
  },
);
`;
};

const defaultModuleUrl = (): URL => new URL('./layout-worker.js', import.meta.url);

/**
 * A {@link ElkRunner} backed by a Blob-URL Web Worker. Call `dispose()` when done:
 * it terminates the worker and revokes the object URL.
 *
 * @throws CloudmapError `E_LAYOUT_WORKER` when the environment has no `Worker`, `Blob` or `URL.createObjectURL`.
 */
export const createInlineWebRunner = (options: InlineWebRunnerOptions = {}): ElkRunner => {
  const globals = globalThis as unknown as {
    Worker?: new (url: string, opts: { type: string }) => WorkerLike;
    Blob?: new (parts: readonly string[], opts: { type: string }) => Blob;
  };
  if (globals.Worker === undefined || globals.Blob === undefined || typeof URL.createObjectURL !== 'function') {
    throw new CloudmapError(E_LAYOUT_WORKER, 'createInlineWebRunner needs a browser environment with Worker, Blob and URL.createObjectURL.');
  }
  const source = options.source ?? inlineWorkerSource(options.moduleUrl ?? defaultModuleUrl(), options.elkUrl);
  let objectUrl: string | undefined;
  const runner = createWebRunner({
    createWorker: () => {
      const WorkerCtor = globals.Worker as new (url: string, opts: { type: string }) => WorkerLike;
      const BlobCtor = globals.Blob as new (parts: readonly string[], opts: { type: string }) => Blob;
      objectUrl = URL.createObjectURL(new BlobCtor([source], { type: 'text/javascript' }));
      return new WorkerCtor(objectUrl, { type: 'module' });
    },
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  return {
    run: runner.run,
    dispose: async () => {
      await runner.dispose?.();
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl);
      objectUrl = undefined;
    },
  };
};
