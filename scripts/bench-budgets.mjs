// SPDX-License-Identifier: MIT

/**
 * The two budgets of the perf pass, measured and asserted rather than assumed:
 *
 *   1. a layout at 2 000 visible nodes finishes in under 3 s IN A WORKER;
 *   2. a per-container layout cache hits at least 80 % from one scan to the next.
 *
 * WHAT "IN A WORKER" MEANS HERE, because a number nobody can reproduce is worse
 * than no number. `createNodeRunner()` runs `@mihari/cloudmap/layout/worker` - the
 * very same ESM module a browser Web Worker loads - on Node `worker_threads`
 * through the `web-worker` shim. So the ELK pass, the structured clone of the
 * graph on the way in and of the laid-out graph on the way back are all measured;
 * what is NOT in a worker is the rest of `layout()` (plan, summarise, pins, scene),
 * because wiring (1) of the architecture notes keeps those on the calling thread
 * too. `2d-main` is the same work with the in-process runner, so the difference
 * between the two rows IS the worker's price.
 *
 * WHY 2D AND ISO ARE SEPARATE ROWS. Isometric mode uses ELK for nothing: the grid
 * packer (`src/layout/grid.ts`) places the cells and the A* router
 * (`src/layout/grid-router.ts`) draws the connectors. Both are new work on a path
 * the 2D numbers say nothing about, so they get their own measurement, on the same
 * fixture, at the same visible-node cap, against the in-process 2D row.
 *
 * MEASURED HONESTLY. Every measurement runs in its own child process under a hard
 * timeout, so a hang is a recorded result; the first run of each is reported
 * separately as the COLD one (worker spawn, elkjs import, JIT) and the verdict is
 * taken on the MEDIAN of the warm runs, with the full sample list printed so the
 * spread is visible. A missed budget is printed as a miss and exits non-zero. It is
 * never a reason to move the budget.
 *
 * Usage:
 *   node scripts/bench-budgets.mjs                                  # every row, both budgets
 *   node scripts/bench-budgets.mjs --measure iso fixtures/perf/10k.json
 *   node scripts/bench-budgets.mjs --repeats 9 --timeout-ms 300000
 *   node scripts/bench-budgets.mjs --one 2d-worker fixtures/perf/10k.json 2000 5   (child mode)
 */
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { cacheHitRate, containerContentHash, containerIndex, driftScan } from './lib/layout-cache-hits.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SELF = fileURLToPath(import.meta.url);

/** The budgets. Both are quoted from the task list; neither moves to fit a number. */
export const LAYOUT_BUDGET_MS = 3_000;
export const CACHE_HIT_BUDGET = 0.8;

/** Visible nodes the layout budget is stated at. */
const TARGET_VISIBLE = 2_000;

/** Layout units per grid cell in isometric mode; the projection is applied to these. */
const TILE = 64;

/** Share of leaves a scan recycles, and how that churn is spread. */
const DRIFT_ROWS = [
  ['clustered', 0.005],
  ['clustered', 0.01],
  ['clustered', 0.02],
  ['clustered', 0.05],
  ['scattered', 0.005],
  ['scattered', 0.01],
  ['scattered', 0.02],
  ['scattered', 0.05],
];

/** The row the cache verdict is taken on: 1 % of an estate recycled the way a real one recycles it. */
const CACHE_VERDICT_ROW = { mode: 'clustered', fraction: 0.01 };

const loadSnapshot = (relative) => JSON.parse(readFileSync(`${ROOT}${relative}`, 'utf8'));

const loadLayout = async () => import(new URL('../packages/cloudmap/dist/layout.js', import.meta.url).href);

/** Median, min and max of a sample list; the median of an even count is the midpoint of the two middles. */
const spread = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  const median = sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
  return { median: round(median), min: round(sorted[0] ?? 0), max: round(sorted.at(-1) ?? 0) };
};

const round = (value) => Math.round(value * 10) / 10;

/** Runs `body` once more than asked: the first is the cold run and never joins the warm spread. */
const repeat = async (repeats, body) => {
  const samples = [];
  for (let i = 0; i <= repeats; i += 1) {
    const started = performance.now();
    const payload = await body(i);
    samples.push({ ms: performance.now() - started, payload });
  }
  const times = samples.map((sample) => sample.ms);
  return {
    cold: round(times[0]),
    samples: times.map(round),
    ...spread(times.slice(1)),
    last: samples.at(-1)?.payload ?? {},
  };
};

/**
 * How long the stages BEFORE the engine take: filter, group-by and summarisation over
 * every resource of the estate. `layout()` runs them on the calling thread whichever
 * runner it was given, so on a big estate they are part of the budget and are not part
 * of the worker - which is the one number that explains why a 10 060-resource estate
 * capped to 2 000 visible nodes costs so much more than a 1 987-resource one.
 */
const measurePlan = (buildPlan, summarisePlan, input, cap) => {
  const started = performance.now();
  const plan = summarisePlan(buildPlan(input), { cap });
  return { planMs: round(performance.now() - started), planNodes: plan.nodes.length };
};

/** `layout()` end to end, with or without the worker runner. */
const measureLayout = async (fixture, cap, repeats, { worker }) => {
  const { buildPlan, createNodeRunner, layout, summarisePlan } = await loadLayout();
  const snapshot = loadSnapshot(fixture);
  const input = { resources: snapshot.resources, relationships: snapshot.relationships };
  const runner = worker ? createNodeRunner() : undefined;
  const options = { visibleNodeCap: cap, projection: '2d', ...(runner === undefined ? {} : { runner }) };
  const measured = await repeat(repeats, async () => (await layout(input, options)).stats);
  await runner?.dispose?.();
  return { ...measured, stats: { ...measured.last, ...measurePlan(buildPlan, summarisePlan, input, cap) } };
};

/**
 * The isometric path end to end on the same plan the 2D row lays out: pack the
 * floor plan, route the connectors over it, and build the scene the renderer draws.
 * The cells become layout units at {@link TILE} per cell, which is the one thing a
 * host does between the packer and the scene.
 */
const measureIso = async (fixture, cap, repeats) => {
  const { buildPlan, buildScene, packGrid, routeGrid, summarisePlan } = await loadLayout();
  const snapshot = loadSnapshot(fixture);
  const input = { resources: snapshot.resources, relationships: snapshot.relationships };
  let last;
  const measured = await repeat(repeats, () => {
    const plan = summarisePlan(buildPlan(input), { cap });
    const packStarted = performance.now();
    const grid = packGrid(plan);
    const packMs = performance.now() - packStarted;
    const routeStarted = performance.now();
    const routing = routeGrid(grid, plan.edges);
    const routeMs = performance.now() - routeStarted;
    const rects = new Map([...grid.cells].map(([id, cell]) => [id, { x: cell.x * TILE, y: cell.y * TILE, w: cell.w * TILE, h: cell.h * TILE }]));
    const routes = new Map([...routing.routes].map(([id, route]) => [id, route.points.map((point) => [point.x * TILE, point.y * TILE])]));
    const built = buildScene(plan, { rects, routes }, { projection: 'iso' });
    last = { plan, grid };
    return {
      packMs: round(packMs),
      routeMs: round(routeMs),
      cells: `${grid.width} x ${grid.height}`,
      visibleNodes: built.scene.nodes.length,
      edges: plan.edges.length,
      routed: routing.stats.routed,
      fallback: routing.stats.fallback,
      crossings: routing.stats.crossings,
      shared: routing.stats.sharedSegments,
      straightEdges: built.straightEdges,
    };
  });
  // The stability rule of grid.ts, timed on its own rather than inside the total:
  // a re-pack seeded with the previous floor plan is what a re-scan actually runs.
  const repackStarted = performance.now();
  if (last !== undefined) packGrid(last.plan, { previous: last.grid });
  const repackMs = round(performance.now() - repackStarted);
  return { ...measured, stats: { ...measured.last, repackMs, ...measurePlan(buildPlan, summarisePlan, input, cap) } };
};

/** Cache key of one container: the content hash of section 5.2 handed to the package's own key builder. */
const keysOf = async (layoutCacheKey, index) =>
  new Map(
    await Promise.all(
      [...index].map(async ([id, content]) => [id, await layoutCacheKey({ contentHash: containerContentHash(content), view: 'default', projection: '2d' })]),
    ),
  );

/** How many of `keys` a cache primed with `primed` still answers - the shipped LRU, eviction included. */
const throughCache = (createMemoryLayoutCache, primed, keys, maxEntries) => {
  const cache = maxEntries === undefined ? createMemoryLayoutCache() : createMemoryLayoutCache({ maxEntries });
  for (const key of primed.values()) cache.set(key, {});
  let hits = 0;
  for (const key of keys.values()) if (cache.get(key) !== undefined) hits += 1;
  return { hits, rate: keys.size === 0 ? 0 : hits / keys.size };
};

/** The layout-cache budget: per-container keys across one scan-to-scan drift, at several magnitudes. */
const measureCache = async (fixture) => {
  const { createMemoryLayoutCache, layoutCacheKey } = await loadLayout();
  const snapshot = loadSnapshot(fixture);
  const before = containerIndex(snapshot.resources, snapshot.relationships);
  const keysBefore = await keysOf(layoutCacheKey, before);
  const wholeBefore = containerContentHash({
    childIds: snapshot.resources.map((resource) => resource.id),
    edgeKeys: snapshot.relationships.map((edge) => edge.key),
  });
  const rows = [];
  for (const [mode, fraction] of DRIFT_ROWS) {
    const drifted = driftScan(snapshot.resources, snapshot.relationships, { fraction, mode, seed: 1 });
    const after = containerIndex(drifted.resources, drifted.relationships);
    const keysAfter = await keysOf(layoutCacheKey, after);
    const unbounded = cacheHitRate(keysBefore, keysAfter);
    const wholeAfter = containerContentHash({
      childIds: drifted.resources.map((resource) => resource.id),
      edgeKeys: drifted.relationships.map((edge) => edge.key),
    });
    rows.push({
      mode,
      fraction,
      recycled: drifted.recycled,
      containers: unbounded.containers,
      hits: unbounded.hits,
      rate: unbounded.rate,
      lruDefault: throughCache(createMemoryLayoutCache, keysBefore, keysAfter).rate,
      lruSized: throughCache(createMemoryLayoutCache, keysBefore, keysAfter, keysBefore.size).rate,
      // What `pipeline.ts` implements today: ONE entry keyed on the whole estate.
      wholeEstate: wholeBefore === wholeAfter ? 1 : 0,
    });
  }
  return { containers: keysBefore.size, rows };
};

const runChild = async (variant, fixture, cap, repeats) => {
  const measured =
    variant === '2d-worker'
      ? await measureLayout(fixture, cap, repeats, { worker: true })
      : variant === '2d-main'
        ? await measureLayout(fixture, cap, repeats, { worker: false })
        : variant === 'iso'
          ? await measureIso(fixture, cap, repeats)
          : variant === 'cache'
            ? await measureCache(fixture)
            : undefined;
  if (measured === undefined) throw new Error(`unknown variant ${variant}`);
  process.stdout.write(
    `##RESULT##${JSON.stringify({
      ok: true,
      variant,
      fixture,
      maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
      heapMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      ...measured,
    })}\n`,
  );
};

const measure = (variant, fixture, cap, repeats, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [SELF, '--one', variant, fixture, String(cap), String(repeats)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ ok: false, timedOut: true, timeoutMs, variant, fixture });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('exit', (code) => {
      clearTimeout(timer);
      const marker = out.indexOf('##RESULT##');
      if (marker >= 0) return resolve(JSON.parse(out.slice(marker + 10)));
      resolve({ ok: false, threw: true, code, variant, fixture, error: err.trim().split('\n').slice(0, 4).join(' | ') });
    });
  });

const percent = (rate) => `${(rate * 100).toFixed(1)} %`;

const describeTiming = (result) => {
  if (result.timedOut) return `TIMED OUT at ${result.timeoutMs / 1000} s`;
  if (result.ok !== true) return `THREW (exit ${result.code}): ${result.error}`;
  const stats = result.stats ?? {};
  const visible = stats.visibleNodes ?? 0;
  const tail =
    result.variant === 'iso'
      ? `plan+summarise ${stats.planMs} ms · pack ${stats.packMs} ms · re-pack ${stats.repackMs} ms · route ${stats.routeMs} ms · ${stats.cells} cells · ${stats.routed} edges (fallback ${stats.fallback}, crossings ${stats.crossings})`
      : `plan+summarise ${stats.planMs} ms · ${stats.strategy} · straightEdges ${stats.straightEdges} · fallback ${stats.usedPartitionFallback}`;
  return `median ${result.median} ms  (warm ${result.min}-${result.max}, cold ${result.cold})  ${visible} visible · maxRSS ${result.maxRssMb} MB\n${' '.repeat(6)}${tail}\n${' '.repeat(6)}samples ${result.samples.join(', ')} ms`;
};

const printCache = (result) => {
  if (result.ok !== true) return console.log(describeTiming(result));
  console.log(`      ${result.containers} containers keyed with layoutCacheKey()`);
  console.log('      churn                 recycled   hits              unbounded   LRU(32)   LRU(sized)   whole-estate key');
  for (const row of result.rows) {
    const label = `${row.mode} ${(row.fraction * 100).toFixed(1)} %`.padEnd(20);
    const hits = `${row.hits}/${row.containers}`.padEnd(10);
    console.log(
      `      ${label}  ${String(row.recycled).padStart(6)}   ${hits}  ${percent(row.rate).padStart(9)}   ${percent(row.lruDefault).padStart(7)}   ${percent(row.lruSized).padStart(10)}   ${percent(row.wholeEstate).padStart(8)}`,
    );
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  const oneAt = args.indexOf('--one');
  if (oneAt >= 0) return runChild(args[oneAt + 1], args[oneAt + 2], Number(args[oneAt + 3]), Number(args[oneAt + 4]));

  const numeric = (flag, fallback) => {
    const at = args.indexOf(flag);
    return at >= 0 ? Number(args[at + 1]) : fallback;
  };
  const timeoutMs = numeric('--timeout-ms', 300_000);
  const repeats = numeric('--repeats', 5);
  const cap = numeric('--cap', TARGET_VISIBLE);

  const rows = [
    ['2d-worker', 'fixtures/perf/synthetic-2k.json'],
    ['2d-main', 'fixtures/perf/synthetic-2k.json'],
    ['iso', 'fixtures/perf/synthetic-2k.json'],
    ['2d-worker', 'fixtures/perf/10k.json'],
    ['2d-main', 'fixtures/perf/10k.json'],
    ['iso', 'fixtures/perf/10k.json'],
    ['cache', 'fixtures/perf/10k.json'],
  ];
  const measureAt = args.indexOf('--measure');
  const selected = measureAt >= 0 ? [[args[measureAt + 1], args[measureAt + 2]]] : rows;

  console.log(`# bench-budgets · node ${process.version} · ${process.platform}/${process.arch}`);
  console.log(`# budgets: layout < ${LAYOUT_BUDGET_MS} ms at ${cap} visible nodes in a worker · cache hit rate >= ${percent(CACHE_HIT_BUDGET)}`);
  console.log(`# ${repeats} warm runs per timing row after one cold run · timeout ${timeoutMs / 1000} s per row\n`);

  const results = [];
  for (const [variant, fixture] of selected) {
    process.stdout.write(`${variant.padEnd(10)} ${fixture.padEnd(34)} … `);
    const result = await measure(variant, fixture, cap, repeats, timeoutMs);
    results.push(result);
    if (variant === 'cache') {
      console.log('');
      printCache(result);
    } else {
      console.log(describeTiming(result));
    }
  }

  // Isometric is held to the same 3 s: a layout is a layout, and the iso path has no
  // worker protocol to hide behind. `2d-main` is context for the other two, not a budget.
  const timedRows = results.filter((result) => result.variant === '2d-worker' || result.variant === 'iso');
  const cacheRow = results.find((result) => result.variant === 'cache');
  const verdicts = [];
  for (const row of timedRows) {
    const visible = row.stats?.visibleNodes ?? 0;
    const where = row.variant === 'iso' ? 'iso, in-process' : 'worker';
    const warm = (row.samples ?? []).slice(1);
    const over = warm.filter((sample) => sample >= LAYOUT_BUDGET_MS).length;
    const passed = row.ok === true && row.median < LAYOUT_BUDGET_MS;
    // A median that clears the budget while a third of the warm runs do not is not
    // headroom, and a verdict line that hid it would be the tuning this script exists
    // to avoid. The cold run is counted separately for the same reason.
    const straddle = `${over === 0 ? '' : `, ${over}/${warm.length} warm runs over it`}${row.cold >= LAYOUT_BUDGET_MS ? ', cold run over it' : ''}`;
    verdicts.push({ name: `layout < ${LAYOUT_BUDGET_MS} ms · ${row.fixture} at ${visible} visible (${where})`, passed, value: `${row.median} ms${straddle}` });
  }
  if (cacheRow !== undefined) {
    const row = cacheRow.rows?.find((entry) => entry.mode === CACHE_VERDICT_ROW.mode && entry.fraction === CACHE_VERDICT_ROW.fraction);
    verdicts.push({
      name: `cache hit rate >= ${percent(CACHE_HIT_BUDGET)} · ${CACHE_VERDICT_ROW.mode} churn ${CACHE_VERDICT_ROW.fraction * 100} %`,
      passed: row !== undefined && row.rate >= CACHE_HIT_BUDGET,
      value: row === undefined ? 'not measured' : percent(row.rate),
    });
  }

  // Printed next to the verdict on purpose: the budget is met on ONE churn shape,
  // and a reader who sees only the green line would not know which.
  const notes = [];
  const clustered = cacheRow?.rows?.find((entry) => entry.mode === 'clustered' && entry.fraction === CACHE_VERDICT_ROW.fraction);
  const scattered = cacheRow?.rows?.find((entry) => entry.mode === 'scattered' && entry.fraction === CACHE_VERDICT_ROW.fraction);
  if (scattered !== undefined) {
    notes.push(`the same churn spread uniformly over the estate hits ${percent(scattered.rate)}, not ${percent(clustered?.rate ?? 0)} - the budget holds on clustered churn only`);
  }
  if (clustered !== undefined) {
    notes.push(`createMemoryLayoutCache() at its default 32 entries answers ${percent(clustered.lruDefault)} of ${cacheRow?.containers} containers: a host must size the cache to its estate`);
  }

  console.log('');
  for (const verdict of verdicts) console.log(`${verdict.passed ? '[ok]  ' : '[MISS]'} ${verdict.name}: ${verdict.value}`);
  for (const note of notes) console.log(`[note] ${note}`);
  const missed = verdicts.filter((verdict) => !verdict.passed);
  if (missed.length > 0) console.log(`\n${missed.length} budget(s) missed. The number above is the measurement, not a threshold to move.`);
  process.exitCode = missed.length === 0 ? 0 : 1;
};

await main();
