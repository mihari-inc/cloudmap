#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Pack smoke test (`pack` CI job): packs every workspace package, installs the
 * tarballs into a scratch consumer with npm and asserts
 *   - no vendor artwork is pulled in by default, and no cloud SDK reaches a
 *     consumer that installed no provider package,
 *   - every built subpath of the exports map loads through `require()` / `import()`,
 *   - the runtime assets the bundles resolve by path are inside the tarball,
 *   - `./layout/worker-inline` really carries an embedded worker source,
 *   - `./otel` is `require()`-able from a CommonJS host and exposes its builders
 *     (the app's worker consumes it that way),
 *   - a Vite application can build against `./view` and wiring (1) of the layout
 *     worker (`@mihari/cloudmap/layout/worker?worker`), when vite is installed,
 *   - the `cloudmap` bin prints the supported `npx @mihari/cloudmap-cli` usage,
 *   - a consumer that installs **only** `@mihari/cloudmap` pulls no cloud SDK,
 *     so the core stays browser-bundleable,
 *   - a consumer that installs **only** `@mihari/cloudmap-cli` still pulls no
 *     cloud SDK and no provider package, and `cloudmap discover aws` there
 *     prints the install hint and exits 1 (03-ARCHITECTURE.md §10) rather than
 *     failing with a module-resolution stack trace.
 * Subpaths whose artefacts are not built yet are reported as skipped.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WORKSPACE_PACKAGES } from './lib/license-policy.mjs';
import {
  CONSUMER_ISOLATION_POLICIES,
  forbiddenPresent,
} from './lib/pack-isolation.mjs';
import { planSubpathChecks, resolveTarget, specifierOf } from './lib/pack-smoke-plan.mjs';

const require = createRequire(import.meta.url);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(rootDir, '.pack-smoke');
/** The consumer that installs every package: the one the subpath checks load from. */
const consumerDir = join(outDir, 'everything');

/** @returns {readonly string[]} the pnpm command, reusing the running pnpm when invoked through it */
const pnpmCommand = () => {
  const execPath = process.env['npm_execpath'];
  return execPath !== undefined && /pnpm/.test(execPath) ? [process.execPath, execPath] : ['pnpm'];
};

/**
 * @param {readonly string[]} command
 * @param {string} cwd
 * @returns {string}
 */
const run = ([bin, ...args], cwd) =>
  execFileSync(bin, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** @returns {readonly { readonly name: string, readonly tarball: string, readonly manifest: any }[]} */
const packAll = () => {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const [bin, ...prefix] = pnpmCommand();
  return WORKSPACE_PACKAGES.map((dir) => {
    const packageDir = join(rootDir, 'packages', dir);
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    const before = new Set(readdirSync(outDir));
    run([bin, ...prefix, 'pack', '--pack-destination', outDir], packageDir);
    const tarball = readdirSync(outDir).find((f) => f.endsWith('.tgz') && !before.has(f));
    if (tarball === undefined) throw new Error(`pnpm pack produced no tarball for ${manifest.name}`);
    return Object.freeze({ name: manifest.name, tarball: join(outDir, tarball), manifest });
  });
};

/**
 * Installs one scratch consumer from the tarballs and asserts the packages its
 * policy forbids are absent from the resulting tree.
 * @param {import('./lib/pack-isolation.mjs').ConsumerIsolationPolicy} policy
 * @param {Record<string, string>} byName package name -> `file:` specifier
 * @returns {string} the consumer directory
 */
const installIsolated = (policy, byName) => {
  const specifierOfPackage = (/** @type {string} */ name) => {
    const spec = byName[name];
    if (spec === undefined) throw new Error(`${name} was not packed`);
    return spec;
  };
  const dependencies = Object.fromEntries(policy.installs.map((name) => [name, specifierOfPackage(name)]));
  // `workspace:*` is not resolvable from a registry: the core is a hard
  // dependency of every package here and always comes from its own tarball.
  const overrides = { ...dependencies, '@mihari/cloudmap': specifierOfPackage('@mihari/cloudmap') };
  const dir = join(outDir, policy.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: `pack-smoke-${policy.id}`, private: true, version: '0.0.0', dependencies, overrides }, null, 2),
  );
  run(['npm', 'install', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error'], dir);

  const installed = forbiddenPresent(policy.forbids, (name) => existsSync(join(dir, 'node_modules', name)));
  if (installed.length > 0) {
    throw new Error(`[${policy.id}] ${policy.why}, but installing ${policy.installs.join(', ')} pulled in: ${installed.join(', ')}`);
  }
  console.log(`[ok] ${policy.id}: installs ${policy.installs.join(', ')}, pulls none of ${policy.forbids.join(', ')}`);
  return dir;
};

/**
 * @param {string} name
 * @param {string} specifier
 * @param {string | undefined} target
 * @returns {boolean} whether the artefact exists in the installed package
 */
const isBuilt = (name, specifier, target) => {
  const built = target !== undefined && existsSync(join(consumerDir, 'node_modules', name, target));
  if (!built) console.log(`[skip] ${specifier}: not built in this release (${target ?? 'no target'})`);
  return built;
};

/** @param {{ readonly name: string, readonly manifest: any }} pkg */
const checkSubpaths = ({ name, manifest }) => {
  const exportsMap = manifest.exports ?? {};
  const plan = planSubpathChecks(name, exportsMap);
  const keyOf = (/** @type {string} */ spec) =>
    Object.keys(exportsMap).find((key) => specifierOf(name, key) === spec) ?? '.';
  for (const spec of plan.requires) {
    if (!isBuilt(name, spec, resolveTarget(exportsMap[keyOf(spec)], 'require'))) continue;
    run([process.execPath, '-e', `require(${JSON.stringify(spec)})`], consumerDir);
    console.log(`[ok] require(${spec})`);
  }
  for (const spec of plan.imports) {
    if (!isBuilt(name, spec, resolveTarget(exportsMap[keyOf(spec)], 'import'))) continue;
    run([process.execPath, '--input-type=module', '-e', `await import(${JSON.stringify(spec)})`], consumerDir);
    console.log(`[ok] import(${spec})`);
  }
};

/** Assets a built bundle resolves by path at run time, so they must ship. */
const PACKAGED_ASSETS = Object.freeze([
  ['@mihari/cloudmap', 'dist/fonts/AtkinsonHyperlegible-Regular.ttf'],
  ['@mihari/cloudmap', 'dist/fonts/OFL.txt'],
  ['@mihari/cloudmap', 'schema/cloudmap.snapshot.v1.json'],
]);

const checkAssets = () => {
  for (const [name, asset] of PACKAGED_ASSETS) {
    if (!existsSync(join(consumerDir, 'node_modules', name, asset))) {
      throw new Error(`${name} does not ship ${asset}`);
    }
    console.log(`[ok] ${name} ships ${asset}`);
  }
};

/**
 * `createInlineWebRunner` is only useful if the embedded worker source is non-empty, and
 * only WORKS if it also carries the elkjs URL: the worker reaches the engine through a
 * bare specifier no browser resolves, which is what made the documented bundler-less
 * runner throw on its first layout. The tarball must ship that handshake. Whether it
 * then lays a graph out is a browser question, answered by
 * `playground/tests/inline-runner.spec.ts`.
 */
const checkInlineWorker = () => {
  const script = [
    "const { inlineWorkerSource } = await import('@mihari/cloudmap/layout/worker-inline');",
    "const source = inlineWorkerSource('https://example.test/layout-worker.js', 'https://example.test/elk.bundled.js');",
    "if (typeof source !== 'string' || source.length === 0) throw new Error('empty inline worker source');",
    "if (!source.includes('https://example.test/elk.bundled.js')) throw new Error('inline worker source carries no elkjs URL');",
    "if (/^\\s*await\\s/m.test(source)) throw new Error('inline worker source uses a top-level await: the first message would be dropped');",
  ].join('\n');
  run([process.execPath, '--input-type=module', '-e', script], consumerDir);
  console.log('[ok] ./layout/worker-inline embeds a worker source that names elkjs');
};

/** The app's worker is CommonJS: the telemetry builders must load through `require()`. */
const checkOtel = () => {
  const script = [
    "const otel = require('@mihari/cloudmap/otel');",
    "for (const name of ['entitiesFromAttrs', 'linkEntities', 'summariseSignalPresence', 'splitKsmClusters', 'buildKsmTree', 'inferServiceEdges']) {",
    "  if (typeof otel[name] !== 'function') throw new Error(`./otel does not export ${name}`);",
    '}',
  ].join('\n');
  run([process.execPath, '-e', script], consumerDir);
  console.log('[ok] require(@mihari/cloudmap/otel) exposes the telemetry builders');
};

const VITE_SMOKE_MAIN = `import LayoutWorker from '@mihari/cloudmap/layout/worker?worker';
import { createWebRunner } from '@mihari/cloudmap/layout';
import { createViewer } from '@mihari/cloudmap/view';

// Wiring (1) of the README: Vite resolves the \`?worker\` suffix through its module graph.
globalThis.cloudmapSmoke = { createViewer, runner: createWebRunner({ createWorker: () => new LayoutWorker() }) };
`;

/**
 * Builds a minimal Vite application against the installed tarball. Skipped when vite is
 * not installed (it is a devDependency of the workspace root, never of a package).
 * @returns {boolean} whether the smoke ran
 */
const checkVite = () => {
  let vite;
  try {
    // vite's `exports` map does not expose its bin, so go through its manifest.
    vite = join(dirname(require.resolve('vite/package.json', { paths: [rootDir] })), 'bin', 'vite.js');
  } catch {
    console.log('[skip] vite smoke: vite is not installed');
    return false;
  }
  if (!existsSync(vite)) {
    console.log('[skip] vite smoke: vite is installed without its bin');
    return false;
  }
  // Inside the consumer, so the app resolves the *installed tarball* and not the workspace.
  const appDir = join(consumerDir, 'vite-smoke');
  mkdirSync(join(appDir, 'src'), { recursive: true });
  writeFileSync(join(appDir, 'index.html'), '<!doctype html><html><body><div id="map"></div><script type="module" src="/src/main.js"></script></body></html>\n');
  writeFileSync(join(appDir, 'src', 'main.js'), VITE_SMOKE_MAIN);
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'vite-smoke', private: true, version: '0.0.0', type: 'module' }, null, 2));
  const output = run([process.execPath, vite, 'build', appDir, '--logLevel', 'warn'], consumerDir);
  const built = readdirSync(join(appDir, 'dist', 'assets'));
  if (!built.some((file) => file.startsWith('layout-worker'))) {
    throw new Error(`the Vite build emitted no layout worker chunk: ${built.join(', ')}\n${output}`);
  }
  console.log('[ok] vite build against ./view and ./layout/worker?worker');
  return true;
};

/**
 * Asking for a provider that is not installed has to be a sentence, not a
 * resolution stack trace (03-ARCHITECTURE.md §10).
 * @param {string} cliOnlyDir the consumer that installed only the CLI
 */
const checkMissingProviderHint = (cliOnlyDir) => {
  const bin = join(cliOnlyDir, 'node_modules', '.bin', 'cloudmap');
  const result = spawnSync(bin, ['discover', 'aws'], { cwd: cliOnlyDir, encoding: 'utf8' });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 1) throw new Error(`discover aws without the provider exited ${String(result.status)}, expected 1\n${output}`);
  if (!output.includes('npm i @mihari/cloudmap-aws')) throw new Error(`discover aws printed no install hint:\n${output}`);
  if (/ERR_MODULE_NOT_FOUND|Cannot find package|at Module\._/.test(output)) throw new Error(`discover aws leaked a resolution stack trace:\n${output}`);
  console.log('[ok] cloudmap discover aws without @mihari/cloudmap-aws: install hint, exit 1');
};

const checkBin = () => {
  const bin = join(consumerDir, 'node_modules', '.bin', 'cloudmap');
  const output = run([bin, '--help'], consumerDir);
  if (!output.includes('npx @mihari/cloudmap-cli')) throw new Error('cloudmap --help does not print the supported usage');
  if (/npx cloudmap(?!-)/.test(output)) throw new Error('cloudmap --help advertises the unrelated bare package');
  console.log('[ok] cloudmap --help');
};

const main = () => {
  const packed = packAll();
  const byName = Object.fromEntries(packed.map((p) => [p.name, `file:${p.tarball}`]));
  /** @type {Record<string, string>} */
  const consumers = {};
  for (const policy of CONSUMER_ISOLATION_POLICIES) consumers[policy.id] = installIsolated(policy, byName);
  if (consumers['everything'] !== consumerDir) throw new Error('the everything consumer moved away from consumerDir');
  for (const pkg of packed) checkSubpaths(pkg);
  checkAssets();
  checkInlineWorker();
  checkOtel();
  checkVite();
  checkBin();
  const cliOnly = consumers['cli-only'];
  if (cliOnly === undefined) throw new Error('the cli-only consumer was not installed');
  checkMissingProviderHint(cliOnly);
};

main();
