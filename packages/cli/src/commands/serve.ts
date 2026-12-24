// SPDX-License-Identifier: MIT

/**
 * `cloudmap serve <graph.json>` — a local, interactive viewer.
 *
 * The server binds **127.0.0.1 only**: a topology map is exactly the document an estate's
 * owner does not want reachable from the network. Nothing the page loads comes from
 * anywhere else either — the SVG is inlined, and the viewer modules are read out of the
 * installed `@mihari/cloudmap` and served by this same process, so serving a map makes no
 * outbound request. No layout engine is needed in the browser: the CLI lays the scene out
 * before serving it, so pan, zoom, hover, select and search-and-dim all run over a document
 * that is already drawn. Group By is the one control that needs a fresh layout, so it is
 * offered only when the input was a snapshot: the page posts to a loopback `/relayout`,
 * this process runs `layout()` again and answers the new scene, and no layout engine ever
 * reaches the browser. A `cloudmap.scene/v1` input has no resources left to regroup, so the
 * control is absent there and the route answers `E_VIEW_RELAYOUT_UNAVAILABLE`. `--static`
 * serves the script-free document instead, for a page self-contained byte for byte.
 */
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname, resolve as resolvePath, sep } from 'node:path';

import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import type { View } from '@mihari/cloudmap';
import { renderJson, renderSvg } from '@mihari/cloudmap/render';
import { E_VIEW_RELAYOUT_UNAVAILABLE } from '@mihari/cloudmap/view';

import type { CliCommand } from '../command.js';
import { CliError, describeError } from '../errors.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { describeLayout, loadScene, sceneOfSnapshot } from '../scene.js';
import { EXIT_OK } from '../usage.js';
import { ASSET_PREFIX, MOUNT_PATH, RELAYOUT_PATH, mountScript, viewerPage } from './serve-page.js';
import type { ViewerPage } from './serve-page.js';

export { ASSET_PREFIX, GROUP_BY_CONTROL_ID, MOUNT_PATH, RELAYOUT_PATH, mountScript, viewerPage } from './serve-page.js';
export type { MountOptions, ViewerPage } from './serve-page.js';

/** The viewer could not bind the requested port. */
export const E_SERVE_LISTEN = 'E_SERVE_LISTEN';
/** The engine's browser bundle could not be read from the installed package. */
export const E_SERVE_VIEWER = 'E_SERVE_VIEWER';
/** The only interface the viewer ever binds. */
export const LOOPBACK_HOST = '127.0.0.1';
/** Default port; `--port 0` asks the operating system for a free one. */
export const DEFAULT_PORT = 4747;
/**
 * Sent with every response. `default-src 'none'` is the floor: only the modules this
 * server serves may execute, only this origin may be reached by `fetch` (the Group By
 * re-layout), and there is no base URI, no framing, no plugin. The inline `<style>` block
 * needs `'unsafe-inline'`; the SVG is inline markup, and `data:` covers an icon that
 * arrives as a data URI.
 */
export const CSP_HEADER = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');
/** Largest `POST /relayout` body read; the document is `{"groupBy": "<key>"}` and nothing else. */
export const MAX_RELAYOUT_BODY_BYTES = 4096;
/** The engine subpath whose built closure is served to the page. */
export const VIEW_SUBPATH = '@mihari/cloudmap/view';

/** Listen options: always the loopback interface, never `0.0.0.0`. */
export const listenOptions = (port: number): { readonly host: string; readonly port: number } => ({
  host: LOOPBACK_HOST,
  port,
});

/** Absolute path of the built `./view` entry of the installed engine. */
export const resolveViewEntry = (): string => createRequire(import.meta.url).resolve(VIEW_SUBPATH);

/**
 * Every static import of an ES module: a side-effect `import` opening a statement, or the
 * `from` clause of any other. Anchoring the bare `import` keeps prose out of the graph —
 * zod documents a hook as ``installed by `import "zod/compile"` `` in a comment, and that
 * specifier resolves, so an unanchored match would pull it in for real.
 */
const SPECIFIER = /(?:(?:^|[;}])\s*import\s*|\bfrom\s*)(['"])([^'"\n]+)\1/gm;

const fileAt = (candidate: string): string | undefined => {
  try {
    return statSync(candidate).isFile() ? candidate : undefined;
  } catch {
    return undefined; // A missing file, or a path we may not stat.
  }
};

/** Conditions a browser honours, in the order Node's ESM resolver would try them. */
const ESM_CONDITIONS = ['browser', 'import', 'module', 'default'];
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The file an `exports` entry names under {@link ESM_CONDITIONS}, if it exists. */
const esmTarget = (target: unknown, dir: string): string | undefined => {
  if (typeof target === 'string') return fileAt(resolvePath(dir, target));
  if (!isRecord(target)) return undefined;
  if ('.' in target) return esmTarget(target['.'], dir);
  for (const condition of ESM_CONDITIONS) {
    const hit = esmTarget(target[condition], dir);
    if (hit !== undefined) return hit;
  }
  return undefined;
};

/**
 * ESM entry of the package a `require` resolution landed in. `require` conditions answer
 * with the CommonJS twin of a package that ships both, and a browser cannot instantiate
 * one; `exports` and `module` name the build it can. Anything that is not a package root —
 * a subpath, an unreadable manifest — keeps Node's own answer.
 */
const esmEntry = (specifier: string, required: string): string => {
  const marker = `${sep}node_modules${sep}${specifier.replaceAll('/', sep)}${sep}`;
  const cut = required.lastIndexOf(marker);
  if (cut < 0) return required;
  const dir = required.slice(0, cut + marker.length);
  try {
    const manifest: unknown = JSON.parse(readFileSync(resolvePath(dir, 'package.json'), 'utf8'));
    if (!isRecord(manifest)) return required;
    return esmTarget(manifest.exports, dir) ?? esmTarget(manifest.module, dir) ?? required;
  } catch {
    return required;
  }
};

/** Resolves one import of `from` to an absolute path, the way a browser would need it. */
const resolveSpecifier = (specifier: string, from: string): string | undefined => {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const base = resolvePath(dirname(from), specifier);
    return fileAt(base) ?? fileAt(`${base}.js`) ?? fileAt(`${base}/index.js`);
  }
  try {
    return esmEntry(specifier, createRequire(from).resolve(specifier));
  } catch {
    return undefined;
  }
};

/** The module graph served to the page. */
export interface ViewerModules {
  /** Route of the `./view` entry, the one module {@link mountScript} imports. */
  readonly entry: string;
  /** Route → JavaScript source, every resolvable specifier rewritten into {@link ASSET_PREFIX}. */
  readonly bodies: ReadonlyMap<string, string>;
}

/**
 * Reads the ES module closure of `entry` and rewrites it for the browser, which resolves
 * neither `node_modules` nor a package's `exports` map. Routes are opaque on purpose: no
 * filesystem path of the host machine reaches the page.
 *
 * @param entry - Absolute path of the entry module, from {@link resolveViewEntry}.
 */
export const collectModules = (entry: string): ViewerModules => {
  const routes = new Map<string, string>();
  const bodies = new Map<string, string>();
  const queue: string[] = [entry];

  const routeOf = (file: string): string => {
    const known = routes.get(file);
    if (known !== undefined) return known;
    const route = `${ASSET_PREFIX}m${String(routes.size)}.js`;
    routes.set(file, route);
    return route;
  };

  const entryRoute = routeOf(entry);
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined) continue;
    const route = routeOf(file);
    if (bodies.has(route)) continue;
    const rewrite = (match: string, quote: string, specifier: string): string => {
      const target = resolveSpecifier(specifier, file);
      if (target === undefined) return match;
      queue.push(target);
      return `${match.slice(0, -(specifier.length + 2))}${quote}${routeOf(target)}${quote}`;
    };
    bodies.set(route, readFileSync(file, 'utf8').replace(SPECIFIER, rewrite));
  }
  return { entry: entryRoute, bodies };
};

const meta = { name: 'serve', description: 'Serve a local viewer on the loopback interface' };
const args = {
  file: { type: 'positional', description: 'Snapshot or scene to serve', valueHint: 'graph.json' },
  port: { type: 'string', description: `Port to listen on (${String(DEFAULT_PORT)}; 0 picks a free one)`, default: String(DEFAULT_PORT) },
  static: { type: 'boolean', default: false, description: 'Serve the script-free, byte-self-contained page instead of the interactive viewer (default: interactive)' },
} satisfies ArgsDef;

/** Documents served, built once at start-up. */
export interface ViewerAssets {
  readonly html: string;
  readonly scene: string;
  /** Route → JavaScript body; empty under `--static`. */
  readonly modules: ReadonlyMap<string, string>;
  /**
   * Lays the served snapshot out again under `groupBy` and answers the scene document.
   * Absent when the input was an already-laid-out scene, or under `--static`.
   */
  readonly relayout?: ((groupBy: string | null) => Promise<string>) | undefined;
}

const JS_TYPE = 'text/javascript; charset=utf-8';
const TEXT_TYPE = 'text/plain; charset=utf-8';
/** Headers every response carries: no store, no sniff, no referrer, no foreign script. */
const SAFETY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': CSP_HEADER,
} as const;

const respond = (response: ServerResponse, status: number, type: string, body: string): void => {
  response.writeHead(status, { 'content-type': type, ...SAFETY_HEADERS });
  response.end(body);
};

/** The requested grouping of a `POST /relayout` body: `{"groupBy": "<key>" | null}`. */
export const readGroupBy = (body: string): string | null | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body === '' ? '{}' : body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const key = (parsed as { groupBy?: unknown }).groupBy;
  if (key === null || key === undefined) return null;
  return typeof key === 'string' && key.trim() !== '' ? key.trim() : undefined;
};

/** Reads at most {@link MAX_RELAYOUT_BODY_BYTES} of a request; `undefined` when it is longer. */
const readBody = async (request: IncomingMessage): Promise<string | undefined> => {
  let text = '';
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > MAX_RELAYOUT_BODY_BYTES) return undefined;
  }
  return text;
};

/** Answers `POST /relayout`: the new scene, or why this input cannot be regrouped. */
const handleRelayout = async (assets: ViewerAssets, request: IncomingMessage, response: ServerResponse): Promise<void> => {
  const { relayout } = assets;
  if (relayout === undefined) {
    const detail = `${E_VIEW_RELAYOUT_UNAVAILABLE}: this server offers no re-layout — either the input is an already-laid-out scene, which no longer carries the resources a regrouping needs, or the script-free --static document is being served\n`;
    respond(response, 409, TEXT_TYPE, detail);
    return;
  }
  const body = await readBody(request);
  const groupBy = body === undefined ? undefined : readGroupBy(body);
  if (groupBy === undefined) {
    respond(response, 400, TEXT_TYPE, 'expected a JSON body {"groupBy": "<key>" | null}\n');
    return;
  }
  try {
    respond(response, 200, 'application/json; charset=utf-8', await relayout(groupBy));
  } catch (error) {
    respond(response, 500, TEXT_TYPE, `cannot lay the snapshot out again: ${describeError(error)}\n`);
  }
};

/** Request handler of the viewer: the page, the scene, the re-layout, the module graph, then 404. */
export const createViewerHandler =
  (assets: ViewerAssets) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    if (request.method === 'POST' && path === RELAYOUT_PATH) {
      void handleRelayout(assets, request, response);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      respond(response, 405, TEXT_TYPE, 'method not allowed\n');
      return;
    }
    if (path === '/' || path === '/index.html') {
      respond(response, 200, 'text/html; charset=utf-8', assets.html);
      return;
    }
    if (path === '/scene.json') {
      respond(response, 200, 'application/json; charset=utf-8', assets.scene);
      return;
    }
    const module = path.startsWith(ASSET_PREFIX) ? assets.modules.get(path) : undefined;
    if (module !== undefined) {
      respond(response, 200, JS_TYPE, module);
      return;
    }
    respond(response, 404, TEXT_TYPE, 'not found\n');
  };

/** The engine's browser closure plus the mount module, keyed by route. */
const viewerModules = (relayout: boolean): ReadonlyMap<string, string> => {
  try {
    const { entry, bodies } = collectModules(resolveViewEntry());
    return new Map([...bodies, [MOUNT_PATH, mountScript(entry, { relayout })]]);
  } catch (error) {
    const detail = `${describeError(error)}; pass --static to serve the script-free page instead`;
    throw new CliError(E_SERVE_VIEWER, `cannot read the browser bundle of ${VIEW_SUBPATH}: ${detail}`);
  }
};

/**
 * Binds `server`, turning a failed `listen` into a {@link CliError}. Node emits
 * `EADDRINUSE` and friends as an `'error'` event on the server, not as a rejection of
 * `listen()`: with no listener attached the event is thrown as an uncaught exception
 * and the process dies with a raw stack trace, bypassing the CLI's exit-code table.
 */
export const listenOrThrow = async (server: Server, port: number): Promise<void> =>
  await new Promise<void>((resolve, reject) => {
    const onError = (error: unknown): void => {
      const busy = typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'EADDRINUSE';
      const detail = busy
        ? `port ${String(port)} is already in use on ${LOOPBACK_HOST}; pass --port 0 to take a free one`
        : `cannot listen on ${LOOPBACK_HOST}:${String(port)}: ${describeError(error)}`;
      reject(new CliError(E_SERVE_LISTEN, detail));
    };
    server.once('error', onError);
    server.listen(listenOptions(port), () => {
      server.removeListener('error', onError);
      resolve();
    });
  });

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const file = parsed.file ?? '';
  const port = Number.parseInt(parsed.port ?? String(DEFAULT_PORT), 10);
  const scriptFree = parsed.static === true;

  const loaded = await loadScene(file);
  if (loaded.stats !== undefined) note(io, describeLayout(loaded.stats));

  const metadata = loaded.snapshotId === undefined ? {} : { snapshotId: loaded.snapshotId };
  // Only a snapshot can be laid out again: a scene document has no resources left.
  const { snapshot } = loaded;
  const relayout =
    scriptFree || snapshot === undefined
      ? undefined
      : async (groupBy: string | null): Promise<string> => {
          const view: View | undefined =
            groupBy === null ? undefined : { name: 'serve', filter: '', groupBy: [groupBy], projection: '2d', excludedKinds: [] };
          const regrouped = await sceneOfSnapshot(snapshot, view);
          return renderJson(regrouped.scene, { ...metadata, pretty: true });
        };
  const canRegroup = relayout !== undefined;
  const modules = scriptFree ? new Map<string, string>() : viewerModules(canRegroup);
  const page: ViewerPage = {
    title: file,
    svg: renderSvg(loaded.scene, { ...metadata, ...(loaded.blueprint === true ? { blueprint: true } : {}) }),
    ...(scriptFree ? {} : { mount: MOUNT_PATH, groupBy: canRegroup }),
  };
  const assets: ViewerAssets = {
    html: viewerPage(page),
    scene: renderJson(loaded.scene, { ...metadata, pretty: true }),
    modules,
    ...(relayout === undefined ? {} : { relayout }),
  };

  const server = createServer(createViewerHandler(assets));
  try {
    await listenOrThrow(server, Number.isNaN(port) ? DEFAULT_PORT : port);
  } catch (error) {
    server.close();
    throw error;
  }
  const address = server.address() as AddressInfo;

  line(io, `Serving ${file} on http://${LOOPBACK_HOST}:${String(address.port)}`);
  const grouping = canRegroup ? `, Group By through ${RELAYOUT_PATH}` : '';
  const mode = scriptFree ? 'Script-free page' : `Interactive viewer, ${String(modules.size)} modules served from here${grouping}`;
  note(io, `${mode}; loopback only, nothing is fetched and nothing leaves this machine. Press Ctrl+C to stop.`);

  return await new Promise<number>((resolve) => {
    const stop = (): void => {
      server.close(() => resolve(EXIT_OK));
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
};

/** The `serve` command. */
export const command: CliCommand = { meta, args, execute };
