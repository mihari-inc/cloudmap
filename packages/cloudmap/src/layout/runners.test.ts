// SPDX-License-Identifier: MIT
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { ELK_URL_GLOBAL, elkUrlOverride, loadElk } from './elk-engine.js';
import { createInProcessRunner, createNodeRunner } from './runner-node.js';
import { createWebRunner } from './runner-web.js';
import { serveLayoutWorker } from './worker.js';
import { inlineWorkerSource } from './worker-inline.js';
import { createWorkerRunner } from './worker-client.js';
import type { ElkNode } from './types.js';
import type { WorkerLike } from './worker-client.js';

const graph: ElkNode = {
  id: 'root',
  layoutOptions: { 'elk.algorithm': 'layered', 'elk.randomSeed': '1' },
  children: [
    { id: 'a', width: 100, height: 40 },
    { id: 'b', width: 100, height: 40 },
  ],
  edges: [{ id: 'e', sources: ['a'], targets: ['b'] }],
};

/** A worker pair wired to the real {@link serveLayoutWorker}, without any thread. */
const fakeWorkerPair = (): WorkerLike => {
  const clientListeners: ((event: { data?: unknown }) => void)[] = [];
  const workerListeners: ((event: { data?: unknown }) => void)[] = [];
  const scope = {
    postMessage: (message: unknown) => {
      for (const listener of clientListeners) listener({ data: message });
    },
    addEventListener: (type: string, listener: (event: { data?: unknown }) => void) => {
      if (type === 'message') workerListeners.push(listener);
    },
  };
  serveLayoutWorker(scope);
  return {
    postMessage: (message: unknown) => {
      for (const listener of workerListeners) listener({ data: message });
    },
    terminate: () => {
      clientListeners.length = 0;
      workerListeners.length = 0;
    },
    addEventListener: (type: string, listener: (event: { data?: unknown }) => void) => {
      if (type === 'message') clientListeners.push(listener);
    },
  };
};

describe('createInProcessRunner', () => {
  it('lays a graph out', async () => {
    const laid = await createInProcessRunner().run(graph);
    expect(laid.children).toHaveLength(2);
    expect(laid.width).toBeGreaterThan(0);
  });

  it('reuses one engine across runs', async () => {
    const runner = createInProcessRunner();
    const [first, second] = await Promise.all([runner.run(graph), runner.run(graph)]);
    expect(second.width).toBe(first.width);
  });
});

describe('the worker protocol', () => {
  it('answers a layout request end to end', async () => {
    const runner = createWorkerRunner(fakeWorkerPair);
    const laid = await runner.run(graph);
    expect(laid.children).toHaveLength(2);
    await runner.dispose?.();
  });

  it('reports a worker failure as a layout error', async () => {
    const broken: WorkerLike = {
      postMessage: () => undefined,
      terminate: () => undefined,
      addEventListener: () => undefined,
    };
    const runner = createWorkerRunner(() => broken, 30);
    await expect(runner.run(graph)).rejects.toSatisfy((e: unknown) => isCloudmapError(e) && e.code === 'E_LAYOUT_WORKER');
  });
});

describe('createWebRunner', () => {
  it('uses the worker the host provides', async () => {
    const laid = await createWebRunner({ worker: fakeWorkerPair() }).run(graph);
    expect(laid.children).toHaveLength(2);
  });

  it('uses a lazy factory', async () => {
    let built = 0;
    const runner = createWebRunner({
      createWorker: () => {
        built += 1;
        return fakeWorkerPair();
      },
    });
    expect(built).toBe(0);
    await runner.run(graph);
    await runner.run(graph);
    expect(built).toBe(1);
  });

  it('refuses to be built without a worker', () => {
    expect(() => createWebRunner({})).toThrowError(/worker/i);
  });
});

const builtWorker = fileURLToPath(new URL('../../dist/layout-worker.js', import.meta.url));

describe('createNodeRunner', () => {
  // The Node runner spawns the *built* worker entry on worker_threads, so this
  // only runs after `pnpm build`; without dist there is nothing to spawn.
  it.skipIf(!existsSync(builtWorker))('lays a graph out on a worker thread', async () => {
    const runner = createNodeRunner({ workerUrl: new URL(`file://${builtWorker}`), timeoutMs: 60_000 });
    try {
      const laid = await runner.run(graph);
      expect(laid.children).toHaveLength(2);
    } finally {
      await runner.dispose?.();
    }
  });
});

describe('inlineWorkerSource', () => {
  const source = inlineWorkerSource('https://cdn.example/layout-worker.js', 'https://cdn.example/elk.bundled.js');

  it('imports the worker entry', () => {
    expect(source).toContain('import("https://cdn.example/layout-worker.js")');
  });

  /**
   * The defect this covers: the worker entry reaches elkjs through the BARE specifier
   * `elkjs/lib/elk.bundled.js`, which no browser resolves without an import map, so the
   * bundler-less runner threw on its first layout. The Blob now publishes the engine URL
   * on `globalThis` before the worker module is imported.
   */
  it('publishes the elkjs URL on globalThis before the worker module is imported', () => {
    expect(source).toContain(`globalThis[${JSON.stringify(ELK_URL_GLOBAL)}] = "https://cdn.example/elk.bundled.js";`);
    expect(source.indexOf(ELK_URL_GLOBAL)).toBeLessThan(source.indexOf('import("https://cdn.example/layout-worker.js")'));
  });

  it('omits the assignment when the page resolves the bare specifier itself', () => {
    expect(inlineWorkerSource('https://cdn.example/layout-worker.js')).not.toContain(ELK_URL_GLOBAL);
  });

  /**
   * And the second defect, found only by running it: a message posted to a module worker
   * while it is still awaiting a TOP-LEVEL await is dropped by Chromium, so the very
   * first layout - the only one a playground ever sends - was lost and timed out 120 s
   * later. The Blob therefore never awaits at the top level: it registers a listener
   * synchronously, starts the import, and replays whatever arrived in between.
   */
  it('never awaits at the top level, and queues messages until the worker is live', () => {
    expect(source).not.toMatch(/^\s*await\s/mu);
    expect(source.indexOf('addEventListener("message"')).toBeLessThan(source.indexOf('import("https://cdn.example/layout-worker.js")'));
    expect(source).toContain('new MessageEvent("message"');
  });

  /** A worker module that 404s must answer, not hang until the layout timeout. */
  it('answers every request with an error when the worker module cannot be loaded', () => {
    expect(source).toContain('ok: false');
  });
});

describe('loadElk', () => {
  const elkFileUrl = pathToFileURL(createRequire(import.meta.url).resolve('elkjs/lib/elk.bundled.js')).href;

  it('loads the engine from an explicit URL', async () => {
    const Elk = await loadElk(elkFileUrl);
    expect(typeof Elk).toBe('function');
  });

  it('loads the engine from the URL a host published on globalThis', async () => {
    const globals = globalThis as Record<string, unknown>;
    globals[ELK_URL_GLOBAL] = elkFileUrl;
    try {
      expect(elkUrlOverride()).toBe(elkFileUrl);
      const laid = await new (await loadElk())().layout(graph);
      expect(laid.children).toHaveLength(2);
    } finally {
      delete globals[ELK_URL_GLOBAL];
    }
  });

  /** A wrong URL must name itself: "not installed" sends a browser host hunting for npm. */
  it('names the URL it could not load', async () => {
    const error = await loadElk('https://cdn.example.invalid/nope.js').catch((cause: unknown) => cause);
    expect(isCloudmapError(error)).toBe(true);
    expect(String(error)).toContain('https://cdn.example.invalid/nope.js');
  });
});
