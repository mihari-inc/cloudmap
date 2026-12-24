// SPDX-License-Identifier: MIT

/**
 * `createInlineWebRunner` in a browser with no bundler at all - the wiring the README
 * and 05-TECH-DOC §2 advertise, and the one that had never been executed.
 *
 * As built, the Blob worker reached elkjs through the bare specifier
 * `elkjs/lib/elk.bundled.js`; no browser resolves that without an import map, so the
 * documented "no bundler needed" runner threw on its first layout. The fix is the
 * `elkUrl` option, which travels to the worker on `globalThis`. This spec loads the
 * published artefact straight off a static server - no Vite anywhere in the page - and
 * lays a graph out, which is the only way to know the fix holds.
 */
import { expect, test } from '@playwright/test';

const WORKER_URL = '/packages/cloudmap/dist/layout-worker.js';
const ELK_URL = '/packages/cloudmap/node_modules/elkjs/lib/elk.bundled.js';
const RUNNER_URL = '/packages/cloudmap/dist/layout-worker-inline.js';

/** The graph is trivial on purpose: what is under test is resolution, not layout quality. */
const GRAPH = {
  id: 'root',
  layoutOptions: { 'elk.algorithm': 'layered', 'elk.randomSeed': '1' },
  children: [
    { id: 'a', width: 100, height: 40 },
    { id: 'b', width: 100, height: 40 },
  ],
  edges: [{ id: 'e', sources: ['a'], targets: ['b'] }],
};

test.beforeEach(async ({ page }) => {
  // A blank document on the same origin: the modules below are fetched as real URLs.
  await page.goto('/playground/dist/index.html');
});

test('lays a graph out from a Blob worker with no bundler', async ({ page }) => {
  const result = await page.evaluate(
    async ([runnerUrl, workerUrl, elkUrl, graph]) => {
      const { createInlineWebRunner } = await import(runnerUrl as string);
      const runner = createInlineWebRunner({ moduleUrl: new URL(workerUrl as string, location.origin).href, elkUrl: new URL(elkUrl as string, location.origin).href });
      try {
        const laid = await runner.run(graph);
        return { children: laid.children.length, width: laid.width ?? 0, placed: laid.children.every((child: { x?: number }) => typeof child.x === 'number') };
      } finally {
        await runner.dispose?.();
      }
    },
    [RUNNER_URL, WORKER_URL, ELK_URL, GRAPH] as const,
  );

  expect(result.children).toBe(2);
  expect(result.width).toBeGreaterThan(0);
  expect(result.placed).toBe(true);
});

/**
 * The failure this pins is the one that shipped: without `elkUrl` the worker falls back
 * to the bare specifier, and a browser with no import map cannot resolve it. It must
 * surface as the engine's own error naming elkjs - never a hung promise, which is how
 * it would have been noticed years later.
 */
test('says elkjs is missing when no engine URL is given', async ({ page }) => {
  const message = await page.evaluate(
    async ([runnerUrl, workerUrl, graph]) => {
      const { createInlineWebRunner } = await import(runnerUrl as string);
      const runner = createInlineWebRunner({ moduleUrl: new URL(workerUrl as string, location.origin).href, timeoutMs: 20_000 });
      try {
        await runner.run(graph);
        return 'no error';
      } catch (cause: unknown) {
        return String((cause as { message?: string }).message ?? cause);
      } finally {
        await runner.dispose?.();
      }
    },
    [RUNNER_URL, WORKER_URL, GRAPH] as const,
  );

  expect(message).toContain('elkjs');
});
