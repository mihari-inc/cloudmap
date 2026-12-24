#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * The dumbest possible static server, rooted at the repository.
 *
 * Playwright needs three trees over HTTP: the built playground, the built engine and
 * the elkjs bundle sitting in `node_modules`. One root covers all three, and a plain
 * `node:http` server keeps the browser test free of a framework whose own behaviour
 * could explain a pass. It is also the only way to exercise the bundler-less runner:
 * `createInlineWebRunner` needs real URLs for the worker and for elkjs.
 *
 * Bound to loopback, no directory listing, and every path resolved back inside the
 * root before a byte is read.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env['CLOUDMAP_PLAYGROUND_PORT'] ?? '4178');

/** Content types the playground and the engine actually serve. */
const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
});

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${String(port)}`);
    const relative = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/u, '');
    const file = join(root, relative);
    // Path traversal: a request for ../../etc/passwd must not escape the root.
    if (file !== root && !file.startsWith(root + sep)) {
      response.writeHead(403).end('forbidden');
      return;
    }
    try {
      const info = await stat(file);
      if (info.isDirectory()) {
        response.writeHead(404).end('no directory listing');
        return;
      }
      response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-length': String(info.size),
        // No COOP/COEP: elkjs is GWT-compiled JavaScript over postMessage, never
        // SharedArrayBuffer, which is why a header-less static host is enough.
        'cache-control': 'no-store',
      });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(404).end('not found');
    }
  })();
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[ok] serving ${root} on http://127.0.0.1:${String(port)}`);
});
