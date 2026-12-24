// SPDX-License-Identifier: MIT

/**
 * Loading the elkjs engine - the one module the Node runners and the Web Worker
 * entry share, and the whole reason they are separate files.
 *
 * `worker.ts` used to reach `loadElk` through `runner-node.ts`, so the built worker
 * chunk carried `import("fs")` and `import("web-worker")` with it: a browser bundler
 * then had to externalise a Node builtin to build a Web Worker. Nothing in here
 * touches a Node or a DOM API, so the worker's module graph stays browser-only.
 *
 * The specifier is the second half of the story. `elkjs/lib/elk.bundled.js` is bare:
 * a bundler resolves it (which is how the Vite `?worker` and webpack wirings get elk
 * inside the worker chunk), but a browser loading the worker straight from a URL has
 * nothing to resolve it against and fails at the first layout. A host in that
 * position publishes the engine URL on `globalThis` under {@link ELK_URL_GLOBAL}
 * before the worker module is evaluated - see `worker-inline.ts`.
 */
import { CloudmapError } from '../errors.js';
import { E_LAYOUT_ENGINE_MISSING } from './types.js';
import type { ElkNode } from './types.js';

/** The slice of the elkjs API this package uses. */
export interface ElkApi {
  layout(graph: ElkNode): Promise<ElkNode>;
}

/** What `elkjs/lib/elk.bundled.js` default-exports. */
export type ElkConstructor = new () => ElkApi;

/**
 * Name of the `globalThis` property a bundler-less host sets to the absolute URL of
 * its elkjs bundle. A global rather than an option because the reader is inside the
 * worker: the only channel a Blob preamble has to the module it then imports.
 */
export const ELK_URL_GLOBAL = '__cloudmapElkUrl';

/** The elkjs URL a host published, or `undefined` when it is the bundler's job. */
export const elkUrlOverride = (): string | undefined => {
  const value = (globalThis as Record<string, unknown>)[ELK_URL_GLOBAL];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
};

/**
 * Loads elkjs and returns its constructor.
 *
 * @param moduleUrl absolute URL of an elkjs bundle; defaults to {@link elkUrlOverride},
 *   then to the bare `elkjs/lib/elk.bundled.js` specifier a bundler or an import map resolves.
 * @throws CloudmapError `E_LAYOUT_ENGINE_MISSING` naming whichever of the two it tried.
 */
export const loadElk = async (moduleUrl?: string): Promise<ElkConstructor> => {
  const url = moduleUrl ?? elkUrlOverride();
  try {
    // Two branches on purpose: the literal is what a bundler follows to inline elkjs
    // into the worker chunk, and folding both into one variable would hide it.
    const module: unknown = url === undefined ? await import('elkjs/lib/elk.bundled.js') : await import(/* @vite-ignore */ url);
    /*
     * `elk.bundled.js` is UMD, and which branch it takes depends on who loaded it. A
     * bundler and Node see CommonJS and hand back `default`; a browser importing the
     * file straight off a URL parses it as an ES module, where `module` and `exports`
     * are not defined - so it falls through to the global branch, exports NOTHING, and
     * assigns `self.ELK` instead. Reading only `default` is why the bundler-less runner
     * failed with "did not export a constructor" on a file that had loaded perfectly.
     * Only a real browser reproduces this; `playground/tests/inline-runner.spec.ts` is
     * the test that does.
     */
    const exported = (module as { default?: unknown }).default;
    const candidate = typeof exported === 'function' ? exported : (globalThis as { ELK?: unknown }).ELK;
    if (typeof candidate !== 'function') throw new Error('elkjs exposed no constructor, neither as a default export nor as the ELK global');
    return candidate as ElkConstructor;
  } catch (cause) {
    const reason =
      url === undefined
        ? 'The elkjs layout engine is not installed (npm i elkjs).'
        : `The elkjs layout engine could not be loaded from ${url} (pass a reachable \`elkUrl\`).`;
    throw new CloudmapError(E_LAYOUT_ENGINE_MISSING, reason, { cause });
  }
};
