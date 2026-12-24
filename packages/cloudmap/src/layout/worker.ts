// SPDX-License-Identifier: MIT

/**
 * The layout worker entry (`@mihari/cloudmap/layout/worker`).
 *
 * One small ESM module that owns an elkjs instance and answers
 * `{ id, graph }` messages with `{ id, ok, graph | error }`. The same file runs in
 * a browser Web Worker and, through the `web-worker` shim, on Node
 * `worker_threads` - which is why nothing here touches a Node or DOM API beyond
 * the worker's own `self`.
 *
 * Browser wiring (Vite): `import LayoutWorker from '@mihari/cloudmap/layout/worker?worker'`
 * then `createWebRunner({ createWorker: () => new LayoutWorker() })`.
 */
import { loadElk } from './elk-engine.js';
import type { LayoutWorkerReply, LayoutWorkerRequest } from './worker-client.js';
import type { ElkNode } from './types.js';

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}

const isRequest = (value: unknown): value is LayoutWorkerRequest =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'number' &&
  typeof (value as { graph?: unknown }).graph === 'object';

let engine: Promise<{ layout(graph: ElkNode): Promise<ElkNode> }> | undefined;

/**
 * elkjs decides at construction time whether it *is* a worker: `elk-worker.min.js`
 * self-registers `self.onmessage` and exports nothing when `document` is missing while
 * `self` exists — which is exactly a worker scope — so `new ELK()` inside one fails with
 * `TypeError: _Worker is not a constructor`. Presenting an empty `document` for the
 * duration of the construction makes it take its library branch and return the in-thread
 * fake worker instead. It is the only bare `document` reference in the bundle (the other
 * is behind an `msie` user-agent test), and the object is removed again immediately.
 */
const newElkEngine = async (): Promise<{ layout(graph: ElkNode): Promise<ElkNode> }> => {
  const global = globalThis as { document?: unknown };
  const owned = !('document' in global);
  if (owned) global.document = {};
  try {
    const Elk = await loadElk();
    return new Elk();
  } finally {
    if (owned) delete global.document;
  }
};

const layoutOnce = async (graph: ElkNode): Promise<ElkNode> => {
  engine ??= newElkEngine();
  return (await engine).layout(graph);
};

/** Wires one worker scope to the layout protocol. Exported so a host can embed it. */
export const serveLayoutWorker = (scope: WorkerScope): void => {
  scope.addEventListener('message', (event) => {
    if (!isRequest(event.data)) return;
    const { id, graph } = event.data;
    void layoutOnce(graph).then(
      (laid) => scope.postMessage({ id, ok: true, graph: laid } satisfies LayoutWorkerReply),
      (error: unknown) => scope.postMessage({ id, ok: false, error: String(error) } satisfies LayoutWorkerReply),
    );
  });
};

const scope = globalThis as unknown as { self?: WorkerScope };
if (scope.self !== undefined && typeof scope.self.addEventListener === 'function') serveLayoutWorker(scope.self);
