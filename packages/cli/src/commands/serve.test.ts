// SPDX-License-Identifier: MIT
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { E_VIEW_RELAYOUT_UNAVAILABLE } from '@mihari/cloudmap/view';

import { CLI_ENTRY, NODE_FLAGS, fixture, runCli, tempDir } from '../testing.js';
import { EXIT_ERROR } from '../usage.js';
import {
  ASSET_PREFIX,
  CSP_HEADER,
  DEFAULT_PORT,
  GROUP_BY_CONTROL_ID,
  LOOPBACK_HOST,
  MOUNT_PATH,
  RELAYOUT_PATH,
  collectModules,
  listenOptions,
  mountScript,
  resolveViewEntry,
  viewerPage,
} from './serve.js';

const SNAPSHOT = fixture('snapshots/aws-small.json');
const URL_LINE = /(http:\/\/127\.0\.0\.1:\d+)/;
/** Any URL the page would have to leave the machine for; `www.w3.org` is a namespace, never fetched. */
const OFF_MACHINE = /https?:\/\/(?!www\.w3\.org)/;
/** Every static import specifier of an ES module, as `collectModules` matches and rewrites them. */
const SPECIFIER = /(?:(?:^|[;}])\s*import\s*|\bfrom\s*)(['"])([^'"\n]+)\1/gm;
/** A `require()` call: the browser has no such function, so the module never instantiates. */
const COMMONJS = /\brequire\(['"]/;
/** Anything a module could load at run time from a literal URL. */
const RUNTIME_LOAD = /\b(?:import|fetch|importScripts|Worker)\s*\(\s*['"][a-z]+:/;

let child: ChildProcessByStdio<null, Readable, Readable> | undefined;

afterEach(() => {
  child?.kill('SIGKILL');
  child = undefined;
});

/** Starts `cloudmap serve` and resolves with the URL it prints. */
const startServer = async (args: readonly string[]): Promise<string> => {
  const started = spawn(process.execPath, [...NODE_FLAGS, CLI_ENTRY, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = started;
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('serve printed no URL within 60 s')), 60_000);
    let buffer = '';
    started.stdout.setEncoding('utf8');
    started.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const url = URL_LINE.exec(buffer)?.[1];
      if (url !== undefined) {
        clearTimeout(timer);
        resolve(url);
      }
    });
    started.on('error', reject);
    started.on('exit', (code) => reject(new Error(`serve exited with ${String(code)}`)));
  });
};

describe('cloudmap serve', () => {
  it('binds the loopback interface only, never 0.0.0.0', () => {
    expect(LOOPBACK_HOST).toBe('127.0.0.1');
    expect(listenOptions(DEFAULT_PORT)).toEqual({ host: '127.0.0.1', port: DEFAULT_PORT });
    expect(JSON.stringify(listenOptions(0))).not.toContain('0.0.0.0');
  });

  it('sends a content security policy that names every directive, not just script-src', () => {
    expect(CSP_HEADER).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
    );
  });

  it('builds a self-contained page without a mount script: the SVG is inline and nothing is fetched', () => {
    const page = viewerPage({ title: 'estate', svg: '<svg id="map"></svg>' });
    expect(page).toContain('<svg id="map"></svg>');
    expect(page).not.toMatch(OFF_MACHINE);
    expect(page).not.toMatch(/<script/);
  });

  it('adds exactly one same-origin module script when a mount script is asked for', () => {
    const page = viewerPage({ title: 'estate', svg: '<svg id="map"></svg>', mount: MOUNT_PATH });
    expect(page).toContain('<svg id="map"></svg>');
    expect(page).toContain(`<script type="module" src="${MOUNT_PATH}"></script>`);
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page).not.toMatch(OFF_MACHINE);
  });

  it('collects the built view closure and rewrites every specifier into the asset route', () => {
    const { entry, bodies } = collectModules(resolveViewEntry());
    expect(bodies.size).toBeGreaterThan(1);
    expect(entry.startsWith(ASSET_PREFIX)).toBe(true);
    expect(bodies.get(entry)).toContain('createViewer');
    for (const [path, body] of bodies) {
      expect(path.startsWith(ASSET_PREFIX)).toBe(true);
      // Not a raw URL scan: the icon registry carries `https://lucide.dev/...` provenance
      // strings as data. What must hold is that nothing is *loaded* from off this machine.
      for (const match of body.matchAll(SPECIFIER)) expect(match[2]?.startsWith(ASSET_PREFIX)).toBe(true);
      expect(body).not.toMatch(RUNTIME_LOAD);
    }
  });

  it('serves the ESM build of every dependency, never its CommonJS twin', () => {
    // Node's `require` conditions answer with the CommonJS entry of a package that
    // ships both. A browser cannot read named exports from one: the module graph
    // fails to instantiate, and the page never mounts.
    const { bodies } = collectModules(resolveViewEntry());
    for (const [path, body] of bodies) expect([path, COMMONJS.test(body)]).toEqual([path, false]);
  });

  it('wires the Group By control onto the loopback relayout route, and omits it when there is none', () => {
    const { entry } = collectModules(resolveViewEntry());
    const wired = mountScript(entry, { relayout: true });
    expect(wired).toContain(GROUP_BY_CONTROL_ID);
    expect(wired).toContain(RELAYOUT_PATH);
    expect(mountScript(entry, { relayout: false })).not.toContain(RELAYOUT_PATH);
  });

  it('writes a mount script that imports the closure entry and nothing else', () => {
    const { entry } = collectModules(resolveViewEntry());
    const script = mountScript(entry, { relayout: true });
    expect(script).toContain(`from "${entry}"`);
    expect(script).not.toMatch(OFF_MACHINE);
    for (const match of script.matchAll(SPECIFIER)) expect(match[2]).toBe(entry);
  });

  it('serves the viewer, the scene and the mounted module graph over the loopback port it prints', async () => {
    const url = await startServer(['serve', SNAPSHOT, '--port', '0']);
    expect(url.startsWith('http://127.0.0.1:')).toBe(true);

    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(page.headers.get('content-security-policy')).toBe(CSP_HEADER);
    const html = await page.text();
    expect(html).toContain('<svg');
    expect(html).toContain(`<script type="module" src="${MOUNT_PATH}"></script>`);
    expect(html).not.toMatch(OFF_MACHINE);

    const scene = await fetch(`${url}/scene.json`);
    expect(scene.status).toBe(200);
    const parsed = (await scene.json()) as { scene: { nodes: unknown[] } };
    expect(parsed.scene.nodes.length).toBeGreaterThan(0);

    const mount = await fetch(`${url}${MOUNT_PATH}`);
    expect(mount.status).toBe(200);
    expect(mount.headers.get('content-type')).toMatch(/text\/javascript/);
    expect(mount.headers.get('content-security-policy')).toBe(CSP_HEADER);
    const script = await mount.text();
    expect(script.length).toBeGreaterThan(0);
    expect(script).not.toMatch(OFF_MACHINE);

    const specifier = SPECIFIER.exec(script)?.[2] ?? '';
    expect(specifier.startsWith(ASSET_PREFIX)).toBe(true);
    const module = await fetch(`${url}${specifier}`);
    expect(module.status).toBe(200);
    expect(module.headers.get('content-type')).toMatch(/text\/javascript/);
    expect((await module.text()).length).toBeGreaterThan(0);

    const missing = await fetch(`${url}${ASSET_PREFIX}../../etc/passwd`);
    expect(missing.status).toBe(404);
  });

  it('serves the script-free document under --static, with no module route and no relayout behind it', async () => {
    const url = await startServer(['serve', SNAPSHOT, '--port', '0', '--static']);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toBe(CSP_HEADER);
    const html = await page.text();
    expect(html).toContain('<svg');
    expect(html).not.toMatch(/<script/);
    expect(html).not.toMatch(OFF_MACHINE);

    const mount = await fetch(`${url}${MOUNT_PATH}`);
    expect(mount.status).toBe(404);

    const relayout = await fetch(`${url}${RELAYOUT_PATH}`, { method: 'POST', body: JSON.stringify({ groupBy: 'account' }) });
    expect(relayout.status).toBe(409);
  });

  it('lays the snapshot out again on POST /relayout, and offers the Group By control that drives it', async () => {
    const url = await startServer(['serve', SNAPSHOT, '--port', '0']);
    const html = await (await fetch(url)).text();
    expect(html).toContain(`id="${GROUP_BY_CONTROL_ID}"`);

    const answer = await fetch(`${url}${RELAYOUT_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ groupBy: 'account' }),
    });
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-security-policy')).toBe(CSP_HEADER);
    const regrouped = (await answer.json()) as { scene: { nodes: unknown[] } };
    expect(regrouped.scene.nodes.length).toBeGreaterThan(0);

    const natural = await fetch(`${url}${RELAYOUT_PATH}`, { method: 'POST', body: JSON.stringify({ groupBy: null }) });
    expect(natural.status).toBe(200);

    const malformed = await fetch(`${url}${RELAYOUT_PATH}`, { method: 'POST', body: 'not json' });
    expect(malformed.status).toBe(400);

    // Every other route keeps refusing a POST.
    expect((await fetch(`${url}/scene.json`, { method: 'POST' })).status).toBe(405);
  });

  it('says the grouping cannot change when the input is an already-laid-out scene', async () => {
    const temp = await tempDir();
    try {
      const scenePath = `${temp.path}/scene.json`;
      const laid = await runCli(['layout', SNAPSHOT, '--out', scenePath]);
      expect(laid.exitCode).toBe(0);

      const url = await startServer(['serve', scenePath, '--port', '0']);
      const html = await (await fetch(url)).text();
      expect(html).not.toContain(`id="${GROUP_BY_CONTROL_ID}"`);

      const answer = await fetch(`${url}${RELAYOUT_PATH}`, { method: 'POST', body: JSON.stringify({ groupBy: 'account' }) });
      expect(answer.status).toBe(409);
      expect(await answer.text()).toContain(E_VIEW_RELAYOUT_UNAVAILABLE);
    } finally {
      await temp.cleanup();
    }
  });

  it('reports a busy port as a CLI error, not as an uncaught listen exception', async () => {
    const url = await startServer(['serve', SNAPSHOT, '--port', '0']);
    const { port } = new URL(url);

    const second = await runCli(['serve', SNAPSHOT, '--port', port]);
    expect(second.exitCode).toBe(EXIT_ERROR);
    expect(second.stderr).toContain('cloudmap serve:');
    expect(second.stderr).toContain(port);
    // An unhandled 'error' event would print a raw Node stack frame instead.
    expect(second.stderr).not.toMatch(/^\s+at .*\(node:/m);
  });
});
