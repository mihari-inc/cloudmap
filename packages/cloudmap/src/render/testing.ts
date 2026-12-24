// SPDX-License-Identifier: MIT

/**
 * Test-only scene builders. The renderer is tested against scenes assembled here
 * by hand — never against `./layout` — so a renderer golden never moves because a
 * layout heuristic changed. The packing below is intentionally trivial and
 * deterministic: children sorted by id, grouped by zone, laid out in fixed rows.
 * Not exported from the package root.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultIconProvider } from '../icons/provider.js';
import type { IconProvider } from '../icons/provider.js';
import { loadIconProvider } from '../icons/lazy.js';
import type { Resource } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import type { NodeStatus } from '../model/view.js';
import type { Rect, SceneBand, SceneEdge, SceneGraph, SceneNode } from './scene.js';
import { resourceIdOf, sceneBounds } from './scene.js';

/** Geometry constants of the hand layout (layout units). */
export const HAND_LAYOUT = Object.freeze({ tileW: 132, tileH: 76, gap: 16, pad: 20, header: 30, cols: 3, band: 8 });

/** A placed sub-tree: nodes and bands relative to its own origin. */
interface Sub {
  readonly nodes: readonly SceneNode[];
  readonly bands: readonly SceneBand[];
  readonly w: number;
  readonly h: number;
}

const HOSTILE_PATH = fileURLToPath(new URL('../../../../fixtures/hostile-names.json', import.meta.url));

/** The repository corpus of customer-controlled strings. */
export const hostileNames = (): ReadonlyArray<{ readonly id: string; readonly value: string }> =>
  (JSON.parse(readFileSync(HOSTILE_PATH, 'utf8')) as { names: Array<{ id: string; value: string }> }).names;

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const shiftRect = (rect: Rect, dx: number, dy: number): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });

const shift = (sub: Sub, dx: number, dy: number): Sub => ({
  nodes: sub.nodes.map((n) => ({ ...n, rect: shiftRect(n.rect, dx, dy) })),
  bands: sub.bands.map((b) => ({ ...b, rect: shiftRect(b.rect, dx, dy) })),
  w: sub.w,
  h: sub.h,
});

const statusOf = (state: string): NodeStatus | undefined => {
  if (state === 'running' || state === 'available') return 'ok';
  if (state === 'stopped' || state === 'terminated') return 'down';
  return undefined;
};

const badgesOf = (resource: Resource): SceneNode['badges'] => [
  ...(resource.tags['env'] === undefined ? [] : [{ kind: 'tag', label: `env=${resource.tags['env']}` }]),
  ...(resource.exposure === 'none' ? [] : [{ kind: 'exposure', label: resource.exposure, severity: 'degraded' as const }]),
];

const sceneNode = (resource: Resource, depth: number, rect: Rect, icons: IconProvider): SceneNode => {
  const status = statusOf(resource.state);
  return {
    id: resource.id,
    kind: resource.kind,
    rect,
    depth,
    parentId: resource.parentId,
    icon: icons.resolve(resource).ref,
    label: resource.name,
    badges: badgesOf(resource),
    ...(status === undefined ? {} : { status }),
  };
};

/** Lays subs out left to right in rows of `cols`, returning them shifted to (x0, y0). */
const packRows = (subs: readonly Sub[], x0: number, y0: number): Sub => {
  const { gap, cols } = HAND_LAYOUT;
  const placed: SceneNode[] = [];
  const bands: SceneBand[] = [];
  let x = x0;
  let y = y0;
  let rowH = 0;
  let width = 0;
  subs.forEach((sub, index) => {
    if (index > 0 && index % cols === 0) {
      y += rowH + gap;
      x = x0;
      rowH = 0;
    }
    const moved = shift(sub, x, y);
    placed.push(...moved.nodes);
    bands.push(...moved.bands);
    x += sub.w + gap;
    rowH = Math.max(rowH, sub.h);
    width = Math.max(width, x - gap - x0);
  });
  return { nodes: placed, bands, w: width, h: y + rowH - y0 };
};

/** Groups children by `scope.zone` (unzoned first), preserving id order inside a group. */
const zoneGroups = (kids: readonly Resource[], subs: readonly Sub[]): ReadonlyArray<{ zone: string; subs: Sub[] }> => {
  const groups = new Map<string, Sub[]>();
  kids.forEach((kid, index) => {
    const zone = kid.scope.zone ?? '';
    const sub = subs[index];
    if (sub === undefined) return;
    groups.set(zone, [...(groups.get(zone) ?? []), sub]);
  });
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([zone, list]) => ({ zone, subs: list }));
};

const container = (resource: Resource, depth: number, kids: readonly Resource[], index: ReadonlyMap<string, readonly Resource[]>, icons: IconProvider): Sub => {
  const { pad, header, gap, band } = HAND_LAYOUT;
  const subs = kids.map((kid) => buildSub(kid, depth + 1, index, icons));
  const nodes: SceneNode[] = [];
  const bands: SceneBand[] = [];
  let y = header + pad;
  let width = 0;
  for (const group of zoneGroups(kids, subs)) {
    const inset = group.zone === '' ? 0 : band;
    const packed = packRows(group.subs, pad + inset, y + inset);
    nodes.push(...packed.nodes);
    bands.push(...packed.bands);
    if (group.zone !== '') {
      bands.push({ containerId: resource.id, zone: group.zone, rect: { x: pad, y, w: packed.w + band * 2, h: packed.h + band * 2 } });
    }
    y += packed.h + inset * 2 + gap;
    width = Math.max(width, packed.w + inset * 2);
  }
  const rect: Rect = { x: 0, y: 0, w: width + pad * 2, h: y - gap + pad };
  return { nodes: [sceneNode(resource, depth, rect, icons), ...nodes], bands, w: rect.w, h: rect.h };
};

function buildSub(resource: Resource, depth: number, index: ReadonlyMap<string, readonly Resource[]>, icons: IconProvider): Sub {
  const kids = index.get(resource.id) ?? [];
  if (kids.length === 0) {
    const rect: Rect = { x: 0, y: 0, w: HAND_LAYOUT.tileW, h: HAND_LAYOUT.tileH };
    return { nodes: [sceneNode(resource, depth, rect, icons)], bands: [], w: rect.w, h: rect.h };
  }
  return container(resource, depth, kids, index, icons);
}

const childIndex = (resources: readonly Resource[]): ReadonlyMap<string, readonly Resource[]> => {
  const index = new Map<string, Resource[]>();
  for (const resource of [...resources].sort(byId)) {
    const key = resource.parentId ?? '';
    index.set(key, [...(index.get(key) ?? []), resource]);
  }
  return index;
};

const centreOf = (node: SceneNode): readonly [number, number] => [node.rect.x + node.rect.w / 2, node.rect.y + node.rect.h / 2];

const edgesOf = (snapshot: Snapshot, nodes: readonly SceneNode[]): readonly SceneEdge[] => {
  const centres = new Map(nodes.map((n) => [n.id, centreOf(n)]));
  return [...snapshot.relationships]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .flatMap((rel) => {
      const from = centres.get(rel.from);
      const to = centres.get(rel.to);
      return from === undefined || to === undefined
        ? []
        : [{ id: rel.key, from: rel.from, to: rel.to, kind: rel.type, points: [from, to], confidence: rel.confidence }];
    });
};

/**
 * The icon chain a snapshot's own providers need, on-demand tables loaded.
 *
 * The production equivalent is the `await` inside `layout()`: the tables are fetched in
 * an async step, and the scene is built synchronously afterwards. A fixture holding an
 * Azure or a Google Cloud row must go through this, or its nodes freeze at the category
 * glyph the eager registry can offer and the golden moves.
 */
export const iconsForSnapshot = async (snapshot: Snapshot): Promise<IconProvider> =>
  loadIconProvider(new Set(snapshot.resources.map((resource) => resource.provider)));

/**
 * A deterministic scene for a snapshot fixture: containment from `parentId`,
 * zone bands from `scope.zone`, edges between placed nodes.
 *
 * `icons` defaults to the eager chain, which is all an AWS or Kubernetes fixture needs;
 * pass {@link iconsForSnapshot} for one that mixes providers.
 */
export const sceneFromSnapshot = (snapshot: Snapshot, icons: IconProvider = defaultIconProvider): SceneGraph => {
  const index = childIndex(snapshot.resources);
  const roots = index.get('') ?? [];
  const packed = packRows(
    roots.map((root) => buildSub(root, 0, index, icons)),
    0,
    0,
  );
  return {
    nodes: packed.nodes,
    edges: edgesOf(snapshot, packed.nodes),
    bands: packed.bands,
    bounds: sceneBounds(packed.nodes),
    projection: '2d',
  };
};

/**
 * The same scene with every other node, in id order, marked as an assertion.
 *
 * Deliberately mixed rather than wholly drawn: a golden can only show that a
 * drawing never renders like an observation when both are in the SAME document,
 * and the alternating rule keeps which-is-which stable across a fixture edit.
 */
export const withDrawnNodes = (scene: SceneGraph): SceneGraph => {
  const drawn = new Set(
    [...scene.nodes]
      .sort(byId)
      .filter((_, index) => index % 2 === 0)
      .map((node) => node.id),
  );
  return { ...scene, nodes: scene.nodes.map((node) => (drawn.has(node.id) ? { ...node, origin: 'drawn' as const } : node)) };
};

/** The draw.io stencil-family hook for a snapshot: the provider of the resource each node draws. */
export const providerOfSnapshot = (snapshot: Snapshot): ((node: SceneNode) => string | undefined) => {
  const providers = new Map(snapshot.resources.map((resource) => [resource.id, resource.provider]));
  return (node) => providers.get(resourceIdOf(node));
};

/** A scene whose every host string comes from `fixtures/hostile-names.json`. */
export const hostileScene = (): SceneGraph => {
  const names = hostileNames();
  const { tileW, tileH, gap, pad, header } = HAND_LAYOUT;
  const leaves: SceneNode[] = names.map((name, i) => ({
    id: `n-${name.id}`,
    kind: 'instance',
    rect: { x: pad + (i % 3) * (tileW + gap), y: header + pad + Math.floor(i / 3) * (tileH + gap), w: tileW, h: tileH },
    depth: 1,
    parentId: 'hostile-container',
    icon: 'lu:box',
    label: name.value,
    badges: [{ kind: name.value, label: name.value, count: i, severity: 'degraded' }],
    status: 'degraded',
  }));
  const root: SceneNode = {
    id: 'hostile-container',
    kind: 'network',
    rect: { x: 0, y: 0, w: pad * 2 + 3 * (tileW + gap) - gap, h: header + pad * 2 + Math.ceil(names.length / 3) * (tileH + gap) },
    depth: 0,
    parentId: null,
    icon: 'lu:box',
    label: names[0]?.value ?? '',
    badges: [],
  };
  const nodes = [root, ...leaves];
  return {
    nodes,
    edges: hostileEdges(leaves, names),
    bands: [{ containerId: root.id, zone: names[1]?.value ?? '', rect: { x: pad / 2, y: header, w: root.rect.w - pad, h: tileH + gap } }],
    bounds: sceneBounds(nodes),
    projection: '2d',
  };
};

const hostileEdges = (leaves: readonly SceneNode[], names: ReadonlyArray<{ value: string }>): readonly SceneEdge[] => {
  const [first, second] = leaves;
  return first === undefined || second === undefined
    ? []
    : [
        {
          id: `${names[2]?.value ?? 'x'}|${first.id}|${second.id}`,
          from: first.id,
          to: second.id,
          kind: names[3]?.value ?? 'routes_to',
          points: [centreOf(first), centreOf(second)],
          confidence: 'inferred',
        },
      ];
};

/** html-validate configuration for an SVG document: the subtree is parsed (not skipped
 * as foreign content) so structural and id rules apply; SVG is XML, so the HTML-only
 * self-closing and attribute-case rules are off. */
const SVG_ELEMENTS = ['svg', 'g', 'rect', 'circle', 'ellipse', 'polygon', 'text', 'tspan', 'use', 'path', 'defs', 'symbol', 'marker', 'desc'] as const;

/** Structural and ARIA smoke of a rendered document; resolves to the messages found. */
export const validateSvgMarkup = async (markup: string): Promise<readonly string[]> => {
  const { HtmlValidate } = await import('html-validate');
  const metadata: Record<string, unknown> = Object.fromEntries(SVG_ELEMENTS.map((name) => [name, { flow: true, phrasing: true }]));
  metadata['svg'] = { flow: true, phrasing: true, foreign: false };
  // <title> inside an <svg> is the SVG accessible name, not the HTML document title.
  metadata['title'] = { flow: true, phrasing: true, permittedParent: ['svg', 'head', 'g', 'symbol', 'marker'] };
  const validator = new HtmlValidate({
    extends: ['html-validate:recommended'],
    elements: ['html5', metadata],
    rules: { 'void-style': 'off', 'no-self-closing': 'off', 'attr-case': 'off' },
  });
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>render</title></head><body>${markup}</body></html>`;
  const report = await validator.validateString(page);
  return report.results.flatMap((result) => result.messages.map((message) => `${message.ruleId}: ${message.message}`));
};

/** The vendored `jgraph/drawio-mcp` `shared/mxfile.xsd` (Apache-2.0; see its header for provenance). */
export const MXFILE_XSD = fileURLToPath(new URL('../../../../fixtures/drawio/mxfile.xsd', import.meta.url));

const xmllint = spawnSync('xmllint', ['--version'], { encoding: 'utf8' });

/** Whether `xmllint` is on the PATH; the XSD checks stand down without it. */
export const HAS_XMLLINT = xmllint.error === undefined && xmllint.status === 0;

/** `xmllint --noout --schema` over a document; the validator's output, empty when the document is valid. */
export const xsdErrors = (markup: string, name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudmap-drawio-'));
  const file = join(dir, `${name}.drawio`);
  writeFileSync(file, markup, 'utf8');
  const run = spawnSync('xmllint', ['--noout', '--schema', MXFILE_XSD, file], { encoding: 'utf8' });
  return run.status === 0 ? '' : `${run.stderr}${run.stdout}`;
};
