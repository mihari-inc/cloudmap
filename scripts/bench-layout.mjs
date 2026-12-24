// SPDX-License-Identifier: MIT

/**
 * Layout measurement spike behind the numbers recorded in `docs/perf.md`.
 *
 * Measures, one line per measurement:
 *   (a) a single `INCLUDE_CHILDREN` layered pass over the whole containment tree,
 *   (b) per-container `SEPARATE_CHILDREN` passes + one parent pass for the
 *       cross-container edges,
 *   (c) the partitioning gate: does the cross-AZ-cycle fixture lay out with
 *       `partitioning.activate` on the VPC node only, or does ELK throw
 *       (elkjs issue #183)?
 *
 * Each measurement runs in its own child process so `maxRSS` is isolated, under
 * a hard timeout; a timeout is a recorded result, not a failure.
 *
 * Usage: node scripts/bench-layout.mjs [--timeout-ms 180000]
 *        node scripts/bench-layout.mjs --measure <variant> <fixture>   (one line)
 *        node scripts/bench-layout.mjs --one <variant> <fixture>   (child mode)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SELF = fileURLToPath(import.meta.url);

const LEAF_W = 120;
const LEAF_H = 64;
const SPACING_BY_DEPTH = [48, 40, 32, 24];

const loadSnapshot = (rel) => JSON.parse(readFileSync(`${ROOT}${rel}`, 'utf8'));

/** Children lists keyed by parent id (`''` = root), in input order. */
const childrenIndex = (resources) => {
  const index = new Map([['', []]]);
  for (const r of resources) index.set(r.id, index.get(r.id) ?? []);
  for (const r of resources) {
    const key = r.parentId ?? '';
    const list = index.get(key) ?? [];
    list.push(r);
    index.set(key, list);
  }
  return index;
};

const depthIndex = (resources) => {
  const byId = new Map(resources.map((r) => [r.id, r]));
  const depth = new Map();
  const of = (r) => {
    const known = depth.get(r.id);
    if (known !== undefined) return known;
    const parent = r.parentId === null ? undefined : byId.get(r.parentId);
    const d = parent === undefined ? 0 : of(parent) + 1;
    depth.set(r.id, d);
    return d;
  };
  for (const r of resources) of(r);
  return depth;
};

const spacingFor = (d) => SPACING_BY_DEPTH[Math.min(d, SPACING_BY_DEPTH.length - 1)];

const zonesOf = (resources) => {
  const zones = new Set();
  for (const r of resources) if (r.placement?.zone) zones.add(r.placement.zone);
  return [...zones].sort();
};

/** ELK node tree; `partitionOn` = set of container ids that activate partitioning. */
const buildTree = (resources, kids, depth, partitionOn, zoneIndex) => {
  const build = (r) => {
    const children = kids.get(r.id) ?? [];
    const d = depth.get(r.id) ?? 0;
    const zone = r.placement?.zone;
    const parentPartitions = r.parentId !== null && partitionOn.has(r.parentId);
    const layoutOptions = {
      'elk.padding': '[top=28,left=16,bottom=16,right=16]',
      'elk.spacing.nodeNode': String(spacingFor(d)),
      ...(partitionOn.has(r.id) ? { 'org.eclipse.elk.partitioning.activate': 'true' } : {}),
      ...(parentPartitions && zone !== undefined
        ? { 'org.eclipse.elk.partitioning.partition': String(zoneIndex.get(zone) ?? 0) }
        : {}),
    };
    return children.length === 0
      ? { id: r.id, width: LEAF_W, height: LEAF_H, layoutOptions }
      : { id: r.id, layoutOptions, children: children.map(build) };
  };
  return (kids.get('') ?? []).map(build);
};

const ROOT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.randomSeed': '1',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.spacing.nodeNodeBetweenLayers': '40',
  'elk.aspectRatio': '1.6',
};

const graphEdges = (relationships) =>
  relationships
    .filter((r) => r.type !== 'contains')
    .map((r) => ({ id: r.key.replaceAll('|', '_'), sources: [r.from], targets: [r.to] }));

const variantA = async (elk, snapshot, { partition = false } = {}) => {
  const kids = childrenIndex(snapshot.resources);
  const depth = depthIndex(snapshot.resources);
  const zoneIndex = new Map(zonesOf(snapshot.resources).map((z, i) => [z, i]));
  const partitionOn = new Set(
    partition ? snapshot.resources.filter((r) => r.kind === 'network').map((r) => r.id) : [],
  );
  const graph = {
    id: 'root',
    layoutOptions: { ...ROOT_OPTIONS, 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' },
    children: buildTree(snapshot.resources, kids, depth, partitionOn, zoneIndex),
    edges: graphEdges(snapshot.relationships),
  };
  return elk.layout(graph);
};

const variantB = async (elk, snapshot) => {
  const kids = childrenIndex(snapshot.resources);
  const depth = depthIndex(snapshot.resources);
  const byId = new Map(snapshot.resources.map((r) => [r.id, r]));
  const sizes = new Map();
  const order = [...snapshot.resources].sort((a, b) => (depth.get(b.id) ?? 0) - (depth.get(a.id) ?? 0));
  const inside = (a, b) => byId.get(a)?.parentId === byId.get(b)?.parentId;
  for (const r of order) {
    const children = kids.get(r.id) ?? [];
    if (children.length === 0) {
      sizes.set(r.id, { width: LEAF_W, height: LEAF_H });
      continue;
    }
    const d = depth.get(r.id) ?? 0;
    const graph = {
      id: r.id,
      layoutOptions: {
        ...ROOT_OPTIONS,
        'elk.hierarchyHandling': 'SEPARATE_CHILDREN',
        'elk.spacing.nodeNode': String(spacingFor(d)),
        'elk.padding': '[top=28,left=16,bottom=16,right=16]',
      },
      children: children.map((c) => ({ id: c.id, ...(sizes.get(c.id) ?? { width: LEAF_W, height: LEAF_H }) })),
      edges: graphEdges(snapshot.relationships).filter(
        (e) => inside(e.sources[0], e.targets[0]) && byId.get(e.sources[0])?.parentId === r.id,
      ),
    };
    const laid = await elk.layout(graph);
    sizes.set(r.id, { width: laid.width ?? LEAF_W, height: laid.height ?? LEAF_H });
  }
  const roots = kids.get('') ?? [];
  return elk.layout({
    id: 'root',
    layoutOptions: { ...ROOT_OPTIONS, 'elk.hierarchyHandling': 'SEPARATE_CHILDREN' },
    children: roots.map((r) => ({ id: r.id, ...(sizes.get(r.id) ?? { width: LEAF_W, height: LEAF_H }) })),
    edges: [],
  });
};

/** Depth-first count of every node in the laid-out result. */
const countNodes = (node) => 1 + (node.children ?? []).reduce((n, c) => n + countNodes(c), 0);

/** Are all children of one zone contiguous along X inside their partitioned container? */
const bandsContiguous = (result, snapshot) => {
  const byId = new Map(snapshot.resources.map((r) => [r.id, r]));
  const walk = (node, out) => {
    for (const c of node.children ?? []) {
      out.push(c);
      walk(c, out);
    }
    return out;
  };
  const all = walk(result, []);
  const zoned = all.filter((n) => byId.get(n.id)?.placement?.zone !== undefined);
  const groups = new Map();
  for (const n of zoned) {
    const z = byId.get(n.id).placement.zone;
    const parent = byId.get(n.id).parentId;
    const key = `${parent}|${z}`;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const spans = [...groups.entries()].map(([key, nodes]) => ({
    key,
    parent: key.split('|')[0],
    min: Math.min(...nodes.map((n) => n.x ?? 0)),
    max: Math.max(...nodes.map((n) => (n.x ?? 0) + (n.width ?? 0))),
  }));
  const overlaps = spans.some((a) =>
    spans.some((b) => a.key !== b.key && a.parent === b.parent && a.min < b.max && b.min < a.max),
  );
  return { zones: spans.length, contiguous: !overlaps, spans };
};

const runChild = async (variant, fixture) => {
  const elkUrl = new URL('../packages/cloudmap/node_modules/elkjs/lib/elk.bundled.js', import.meta.url);
  const { default: ELK } = await import(elkUrl.href);
  const elk = new ELK();
  const snapshot = loadSnapshot(fixture);
  const started = Date.now();
  let payload = {};
  if (variant === 'a') {
    const r = await variantA(elk, snapshot);
    payload = { nodes: countNodes(r) - 1, width: Math.round(r.width ?? 0), height: Math.round(r.height ?? 0) };
  } else if (variant === 'b') {
    const r = await variantB(elk, snapshot);
    payload = { nodes: countNodes(r) - 1, width: Math.round(r.width ?? 0), height: Math.round(r.height ?? 0) };
  } else if (variant === 'partition') {
    const r = await variantA(elk, snapshot, { partition: true });
    payload = { bands: bandsContiguous(r, snapshot) };
  } else {
    throw new Error(`unknown variant ${variant}`);
  }
  process.stdout.write(
    `##RESULT##${JSON.stringify({
      ok: true,
      ms: Date.now() - started,
      maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
      heapMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      ...payload,
    })}\n`,
  );
};

const measure = (variant, fixture, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [SELF, '--one', variant, fixture], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ ok: false, timedOut: true, timeoutMs });
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('exit', (code) => {
      clearTimeout(timer);
      const marker = out.indexOf('##RESULT##');
      if (marker >= 0) return resolve(JSON.parse(out.slice(marker + 10)));
      resolve({ ok: false, threw: true, code, error: err.trim().split('\n').slice(0, 3).join(' | ') });
    });
  });

const describe = (r) => {
  if (r.timedOut) return `TIMED OUT at ${r.timeoutMs / 1000} s`;
  if (r.ok !== true) return `THREW (exit ${r.code}): ${r.error}`;
  const extra = r.bands ? ` zones=${r.bands.zones} contiguous=${r.bands.contiguous}` : ` nodes=${r.nodes}`;
  return `${r.ms} ms · maxRSS ${r.maxRssMb} MB · heap ${r.heapMb} MB${extra}`;
};

const main = async () => {
  const args = process.argv.slice(2);
  const oneAt = args.indexOf('--one');
  if (oneAt >= 0) return runChild(args[oneAt + 1], args[oneAt + 2]);

  const timeoutAt = args.indexOf('--timeout-ms');
  const timeoutMs = timeoutAt >= 0 ? Number(args[timeoutAt + 1]) : 180_000;
  const measureAt = args.indexOf('--measure');
  if (measureAt >= 0) {
    const [variant, fixture] = [args[measureAt + 1], args[measureAt + 2]];
    process.stdout.write(`${variant.padEnd(10)} ${fixture.padEnd(46)} … `);
    const result = await measure(variant, fixture, timeoutMs);
    console.log(describe(result));
    if (result.bands) console.log(`     spans: ${JSON.stringify(result.bands.spans)}`);
    return;
  }
  console.log(`# bench-layout · node ${process.version} · ${process.platform}/${process.arch} · timeout ${timeoutMs / 1000} s`);
  const runs = [
    ['a  INCLUDE_CHILDREN   ', 'a', 'fixtures/layout/vpc-2az-cross-az-cycle.json'],
    ['b  SEPARATE_CHILDREN  ', 'b', 'fixtures/layout/vpc-2az-cross-az-cycle.json'],
    ['a  INCLUDE_CHILDREN   ', 'a', 'fixtures/perf/synthetic-2k.json'],
    ['b  SEPARATE_CHILDREN  ', 'b', 'fixtures/perf/synthetic-2k.json'],
    ['a  INCLUDE_CHILDREN   ', 'a', 'fixtures/perf/synthetic-5k.json'],
    ['b  SEPARATE_CHILDREN  ', 'b', 'fixtures/perf/synthetic-5k.json'],
    ['c  partitioning gate  ', 'partition', 'fixtures/layout/vpc-2az-cross-az-cycle.json'],
  ];
  for (const [label, variant, fixture] of runs) {
    process.stdout.write(`${label} ${fixture.padEnd(46)} … `);
    const result = await measure(variant, fixture, timeoutMs);
    console.log(describe(result));
    if (result.bands) console.log(`     spans: ${JSON.stringify(result.bands.spans)}`);
  }
};

await main();
