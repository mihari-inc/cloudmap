// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import type { SceneGraph } from './scene.js';
import { BLUEPRINT_WATERMARK, CLOUDMAP_SVG_VERSION, COLOR_TOKENS, DEFAULT_PADDING, inlineVarFallbacks, renderSvg, svgDocumentSize, svgIconRefs } from './svg.js';
import { hostileNames, hostileScene, sceneFromSnapshot, validateSvgMarkup, withDrawnNodes } from './testing.js';

const awsScene = sceneFromSnapshot(loadSnapshotFixture('aws-small'));
const svg = renderSvg(awsScene, { snapshotId: 'snap-1', title: 'AWS small' });

const cp = (code: number): string => String.fromCodePoint(code);
const range = (from: number, to: number): string => `${cp(from)}-${cp(to)}`;
const CONTROL_OR_BIDI = new RegExp(`[${range(0, 0x08)}${range(0x0b, 0x1f)}${range(0x7f, 0x9f)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}]`, 'u');

/**
 * Tag scanner. The serializer emits one line, every attribute double-quoted and
 * every value entity-escaped, so a value can never contain a raw `"` or `<` — which
 * makes this tokenizer exact for its output (and any host string that escaped the
 * escaping would show up here as an extra tag or attribute).
 */
const OPEN_TAG = /<([a-z]+)((?:\s+[a-zA-Z:_-]+="[^"]*")*)\s*\/?>/g;
const tagsOf = (markup: string): ReadonlyArray<{ name: string; attributes: ReadonlyArray<readonly [string, string]> }> =>
  [...markup.matchAll(OPEN_TAG)].map((match) => ({
    name: match[1] ?? '',
    attributes: [...(match[2] ?? '').matchAll(/\s([a-zA-Z:_-]+)="([^"]*)"/g)].map((a) => [a[1] ?? '', a[2] ?? ''] as const),
  }));
const withoutDefs = (markup: string): string => markup.replace(/<defs>[\s\S]*?<\/defs>/, '');
const attrValues = (markup: string, attr: string): readonly string[] =>
  [...markup.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, 'g'))].map((m) => m[1] ?? '');
const edgePaths = (markup: string): readonly string[] =>
  [...markup.matchAll(/<path class="cm-edge"[^>]*\sd="([^"]*)"/g)].map((m) => m[1] ?? '');

describe('renderSvg — document shell', () => {
  it('opens an SVG with the namespace, a viewBox, a role and the cloudmap version', () => {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain(`data-cloudmap="${CLOUDMAP_SVG_VERSION}"`);
    expect(svg).toContain('data-snapshot="snap-1"');
    expect(svg).toMatch(/viewBox="-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+"/);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<title id="cm-doc-title">AWS small</title>');
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('inlines a symbol sheet and the edge markers in <defs>', () => {
    const refs = svgIconRefs(awsScene);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(svg).toContain(`<symbol id="ic-${ref.replace(':', '-')}"`);
    expect(svg).toContain('<marker id="cm-arrow-authoritative"');
    expect(svg).toContain('<marker id="cm-arrow-inferred"');
    expect(svg).toContain('<marker id="cm-arrow-declared"');
  });

  it('carries a scene group, an edges group and one empty overlay layer a host fills later', () => {
    expect(svg).toContain('<g id="scene" class="cm-scene">');
    expect(svg).toContain('<g class="cm-edges" role="group" aria-label="Relationships" pointer-events="none">');
    expect(svg).toContain('<g class="cm-overlay" data-layer="overlay"></g>');
    expect(svg.match(/data-layer="overlay"/g)).toHaveLength(1);
  });
});

describe('renderSvg — structure and ARIA', () => {
  it('nests a labelled group per container and marks leaves as images', () => {
    expect(svg).toMatch(/<g role="group" aria-label="prod \(account\)" class="cm-container"/);
    expect(svg).toMatch(/<g role="group" aria-label="eu-west-1 \(region\)"[^>]*data-depth="1"/);
    expect(svg).toMatch(/<g role="img" aria-label="web-1 \(instance\)"[^>]*class="cm-node"[^>]*tabindex="0"/);
  });

  it('draws a plane per container, a tile plus an icon reference per leaf and a badge slot', () => {
    expect(svg).toContain('class="cm-plane"');
    expect(svg).toContain('class="cm-tile"');
    expect(svg).toMatch(/<use href="#ic-[a-z0-9-]+"/);
    expect(svg).toContain('class="cm-badges"');
  });

  it('draws availability-zone bands inside their container', () => {
    expect(svg).toContain('data-zone="eu-west-1a"');
    expect(svg).toContain('data-zone="eu-west-1b"');
    expect(svg).toMatch(/<g class="cm-band" role="group" aria-label="Availability zone eu-west-1a" data-zone="eu-west-1a"><rect /);
  });

  it('renders one group per scene node and nests children inside their parent group', () => {
    expect(svg.match(/\sdata-id="/g)).toHaveLength(awsScene.nodes.length);
    const parent = svg.indexOf('aria-label="prod-vpc (network)"');
    const child = svg.indexOf('aria-label="web-1 (instance)"');
    expect(parent).toBeGreaterThan(-1);
    expect(child).toBeGreaterThan(parent);
  });
});

describe('renderSvg — edges', () => {
  it('routes every edge orthogonally and points it at a confidence marker', () => {
    const paths = edgePaths(svg);
    expect(paths).toHaveLength(awsScene.edges.length);
    for (const d of paths) {
      expect(d).toMatch(/^M -?[\d.]+ -?[\d.]+( L -?[\d.]+ -?[\d.]+)+$/);
      const points = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
      for (let i = 1; i < points.length; i += 1) {
        const previous = points[i - 1];
        const current = points[i];
        if (previous === undefined || current === undefined) continue;
        expect(previous[0] === current[0] || previous[1] === current[1], `segment ${i} of ${d}`).toBe(true);
      }
    }
    expect(svg).toContain('marker-end="url(#cm-arrow-authoritative)"');
    expect(svg).toContain('data-kind="routes_to"');
  });
});

describe('renderSvg — colour tokens', () => {
  it('uses no colour literal outside a var(--cm-*, literal) fallback', () => {
    const body = withoutDefs(svg).replace(/var\(--cm-[a-z0-9-]+,\s*[^()]*\)/g, '');
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(body).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/);
  });

  it('paints every fill and stroke through a token', () => {
    const body = withoutDefs(svg);
    for (const value of [...attrValues(body, 'fill'), ...attrValues(body, 'stroke')]) {
      expect(value === 'none' || value.startsWith('var(--cm-'), value).toBe(true);
    }
  });

  it('inlineVarFallbacks resolves every token to its literal for renderers without CSS variables', () => {
    const inlined = inlineVarFallbacks(svg);
    expect(inlined).not.toContain('var(--cm-');
    expect(inlined).toContain('fill="#');
  });
});

describe('renderSvg — determinism', () => {
  it('renders byte-identically twice and ignores host/time attributes when deterministic', () => {
    expect(renderSvg(awsScene, { snapshotId: 'snap-1', title: 'AWS small' })).toBe(svg);
    const a = renderSvg(awsScene, { generator: 'host-a 1.0' });
    const b = renderSvg(awsScene, { generator: 'host-b 9.9' });
    expect(a).toBe(b);
    expect(a).not.toContain('host-a');
    expect(renderSvg(awsScene, { deterministic: false, generator: 'host-a 1.0' })).toContain('data-generator="host-a 1.0"');
  });

  it('does not depend on the order of the node, edge and band arrays', () => {
    const reversed = {
      ...awsScene,
      nodes: [...awsScene.nodes].reverse(),
      edges: [...awsScene.edges].reverse(),
      bands: [...awsScene.bands].reverse(),
    };
    expect(renderSvg(reversed, { snapshotId: 'snap-1', title: 'AWS small' })).toBe(svg);
  });

  it('contains no timestamp-shaped text', () => {
    expect(svg).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });
});

describe('renderSvg — hostile host strings', () => {
  const hostile = renderSvg(hostileScene(), { snapshotId: '<script>' });

  it('never emits a script, an event handler or an external reference', () => {
    expect(hostile).not.toMatch(/<script/i);
    for (const href of attrValues(hostile, 'href')) expect(href.startsWith('#ic-')).toBe(true);
    expect(hostile).not.toContain('xlink:href');
    // A hostile string may legitimately read "javascript:" inside a label or a
    // data-* value — inert there. What must never happen is it reaching an
    // attribute that dereferences or executes: href, src, style or an on* handler.
    for (const tag of tagsOf(hostile)) {
      for (const [name, value] of tag.attributes) {
        expect(name.startsWith('on'), `${tag.name}[${name}]`).toBe(false);
        expect(['src', 'style', 'xlink:href'], `${tag.name}[${name}]`).not.toContain(name);
        if (name === 'href') expect(value.startsWith('#ic-')).toBe(true);
      }
    }
  });

  it('escapes every hostile name in text nodes, attributes and ids', () => {
    for (const { id, value } of hostileNames()) {
      if (/[<>"']/.test(value)) expect(hostile, id).not.toContain(value);
    }
    expect(hostile).not.toMatch(CONTROL_OR_BIDI);
  });

  it('leaves no host string outside an escaped text node or attribute value', () => {
    const opening = tagsOf(hostile).length;
    const closing = (hostile.match(/<\/[a-z]+>/g) ?? []).length;
    expect(opening + closing).toBe((hostile.match(/</g) ?? []).length);
    const allowed = new Set(['svg', 'title', 'desc', 'defs', 'symbol', 'marker', 'path', 'g', 'rect', 'circle', 'text', 'tspan', 'use']);
    for (const tag of tagsOf(hostile)) expect(allowed, tag.name).toContain(tag.name);
    expect(hostile).toContain('data-snapshot="&lt;script&gt;"');
  });
});

describe('renderSvg — html-validate smoke', () => {
  it('passes the structural and ARIA smoke', async () => {
    await expect(validateSvgMarkup(svg)).resolves.toEqual([]);
    await expect(validateSvgMarkup(renderSvg(hostileScene()))).resolves.toEqual([]);
  });

  it('is not a vacuous check: a duplicate id is reported', async () => {
    const broken = svg.replace('<g id="scene"', '<g id="scene"></g><g id="scene"');
    await expect(validateSvgMarkup(broken)).resolves.not.toEqual([]);
  });
});

describe('renderSvg — empty and unusual scenes', () => {
  it('renders an empty scene as a valid, empty document', async () => {
    const empty = renderSvg({ nodes: [], edges: [], bands: [], bounds: { x: 0, y: 0, w: 0, h: 0 }, projection: '2d' });
    expect(empty).toContain('<g id="scene" class="cm-scene">');
    expect(empty).toContain('data-layer="overlay"');
    await expect(validateSvgMarkup(empty)).resolves.toEqual([]);
  });

  it('treats a node whose parent is missing as a root instead of dropping it', () => {
    const orphan = { ...awsScene, nodes: awsScene.nodes.slice(1) };
    expect(renderSvg(orphan).match(/\sdata-id="/g)).toHaveLength(orphan.nodes.length);
  });
});

describe('renderSvg — band labels are legible above the edges', () => {
  const bandLabels = (markup: string): readonly string[] =>
    [...markup.matchAll(/<g class="cm-band-label"[^>]*data-zone="([^"]*)"/g)].map((m) => m[1] ?? '');

  it('paints the zone labels in their own layer after the edges, not under them', () => {
    const edges = svg.indexOf('<g class="cm-edges"');
    const labels = svg.indexOf('<g class="cm-band-labels"');
    const overlay = svg.indexOf('<g class="cm-overlay"');
    expect(edges).toBeGreaterThan(-1);
    expect(labels).toBeGreaterThan(edges);
    expect(overlay).toBeGreaterThan(labels);
    expect(new Set(bandLabels(svg))).toEqual(new Set(['eu-west-1a', 'eu-west-1b']));
  });

  it('interrupts a crossing edge with a chip drawn immediately before the text', () => {
    const label = svg.slice(svg.indexOf('<g class="cm-band-labels"'), svg.indexOf('<g class="cm-overlay"'));
    const chip = label.indexOf('<rect class="cm-band-chip"');
    const text = label.indexOf('<text');
    expect(chip).toBeGreaterThan(-1);
    expect(text).toBeGreaterThan(chip);
    expect(label).toContain(`fill="var(--cm-band, ${COLOR_TOKENS['band'] ?? ''})"`);
  });

  it('leaves the band rectangle itself behind the children of its container', () => {
    const band = svg.indexOf('<g class="cm-band" role="group"');
    const firstNode = svg.indexOf('class="cm-node"');
    expect(band).toBeGreaterThan(-1);
    expect(band).toBeLessThan(firstNode);
    expect(svg.slice(band, band + 400)).not.toContain('<text');
  });

  it('keeps one label per band and no duplicate ids', () => {
    const ids = [...svg.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1] ?? '');
    expect(new Set(ids).size).toBe(ids.length);
    expect(bandLabels(svg)).toHaveLength(awsScene.bands.length);
  });
});

describe('renderSvg — accessible representation', () => {
  it('does not make the whole tree presentational with an img role on the root', () => {
    const root = svg.slice(0, svg.indexOf('>') + 1);
    expect(root).not.toContain('role="img"');
    expect(root).toContain('role="graphics-document"');
  });

  it('names every relationship and its layer', () => {
    expect(svg).toContain('<g class="cm-edges" role="group" aria-label="Relationships" pointer-events="none">');
    const paths = [...svg.matchAll(/<path class="cm-edge"[^>]*>/g)].map((m) => m[0]);
    expect(paths.length).toBe(awsScene.edges.length);
    for (const path of paths) {
      expect(path).toContain('role="graphics-symbol"');
      expect(path).toMatch(/aria-label="[^"]+"/);
    }
    expect(svg).toMatch(/aria-label="[^"]* routes_to [^"]*"/);
  });

  it('names every availability-zone band as a group', () => {
    expect(svg).toContain('<g class="cm-band" role="group" aria-label="Availability zone eu-west-1a"');
  });

  it('summarises the document in a <desc> for renderers without the graphics roles', () => {
    expect(svg).toMatch(/<desc>\d+ resources, \d+ relationships, \d+ availability zones<\/desc>/);
    expect(svg).toContain(`${String(awsScene.nodes.length)} resources`);
    expect(svg).toContain(`${String(awsScene.edges.length)} relationships`);
  });
});

describe('renderSvg — surfaces separate a tile from its plane', () => {
  const k8s = sceneFromSnapshot(loadSnapshotFixture('k8s-cluster'));
  const deep = renderSvg(k8s);

  it('never paints a leaf tile the same fill as the container it sits in', () => {
    const planes = new Map(
      [...deep.matchAll(/data-id="([^"]*)"[^>]*>\s*<rect class="cm-plane"[^>]*fill="([^"]*)"/g)].map((m) => [m[1] ?? '', m[2] ?? '']),
    );
    const tiles = [...deep.matchAll(/data-id="([^"]*)"[^>]*>\s*<rect class="cm-tile"[^>]*fill="([^"]*)"/g)];
    expect(tiles.length).toBeGreaterThan(0);
    const byId = new Map(k8s.nodes.map((n) => [n.id, n]));
    for (const tile of tiles) {
      const parent = byId.get(tile[1] ?? '')?.parentId ?? '';
      const plane = planes.get(parent);
      if (plane !== undefined) expect(plane, tile[1]).not.toBe(tile[2]);
    }
  });

  it('separates consecutive container depths past depth 3', () => {
    const fills = [...deep.matchAll(/data-depth="(\d+)"[^>]*>\s*<rect class="cm-plane"[^>]*fill="([^"]*)"/g)].map(
      (m) => [Number(m[1]), m[2] ?? ''] as const,
    );
    const byDepth = new Map(fills);
    expect(byDepth.get(3)).not.toBe(byDepth.get(4));
    expect(Math.max(...fills.map(([d]) => d))).toBeGreaterThanOrEqual(4);
  });
});

describe('renderSvg — badge contrast', () => {
  it('never draws badge text in the body text colour on a signal pill', () => {
    const badges = [...svg.matchAll(/<g class="cm-badge"[\s\S]*?<\/g>/g)].map((m) => m[0]);
    expect(badges.length).toBeGreaterThan(0);
    for (const badge of badges) {
      const pill = /<rect[^>]*fill="var\(--cm-([a-z0-9-]+)/.exec(badge)?.[1] ?? '';
      const label = /<text[^>]*fill="var\(--cm-([a-z0-9-]+)/.exec(badge)?.[1] ?? '';
      expect(pill.length, badge).toBeGreaterThan(0);
      if (pill.startsWith('signal-')) expect(label, badge).toBe('text-on-signal');
      else expect(label, badge).toBe('text');
    }
  });
});

describe('renderSvg — summary tiles', () => {
  const last = awsScene.nodes[awsScene.nodes.length - 1];
  const withSummary: SceneGraph = {
    ...awsScene,
    nodes: awsScene.nodes.map((node) => {
      if (node.id !== last?.id) return node;
      const { status: _status, ...rest } = node;
      return { ...rest, summary: { of: 'instance' as const, count: 30 } };
    }),
  };
  const markup = renderSvg(withSummary);

  it('marks a summary tile so it is recognisable without reading the label', () => {
    const summary = /<g[^>]*data-summary-count="30"[\s\S]*?<\/g><\/g>/.exec(markup)?.[0] ?? '';
    expect(summary).toContain('stroke-dasharray');
    expect(summary).toContain('var(--cm-summary,');
    expect(summary).toContain('data-kind="summary"');
    expect(summary).toContain('>30<');
  });

  it('leaves an ordinary tile solid', () => {
    const tile = /<rect class="cm-tile"[^>]*\/>/.exec(svg)?.[0] ?? '';
    expect(tile).not.toContain('stroke-dasharray');
  });
});

describe('renderSvg — labels stay unique and inside their box', () => {
  it('truncates a leaf label in the middle so the identifying tail survives', () => {
    const long = 'database-euwest1000303-004';
    const other = 'database-euwest1000303-007';
    const scene: SceneGraph = {
      ...awsScene,
      nodes: awsScene.nodes.map((node, index) =>
        node.parentId === null ? node : { ...node, label: index % 2 === 0 ? long : other },
      ),
    };
    const markup = renderSvg(scene);
    const labels = [...markup.matchAll(/<text class="cm-label"[^>]*>([^<]*)</g)].map((m) => m[1] ?? '');
    expect(labels.length).toBeGreaterThan(1);
    expect(new Set(labels).size).toBe(2);
    for (const label of labels) expect(label.endsWith('4') || label.endsWith('7')).toBe(true);
  });
});

describe('inlineVarFallbacks — flattening never rewrites a label', () => {
  it('replaces tokens in attribute position only', () => {
    const scene: SceneGraph = {
      ...awsScene,
      nodes: awsScene.nodes.map((node) => (node.parentId === null ? { ...node, label: 'var(--a, RENT)' } : node)),
    };
    const inlined = inlineVarFallbacks(renderSvg(scene));
    expect(inlined).toContain('var(--a, RENT)');
    expect(inlined).not.toContain('var(--cm-');
    expect(inlined).toContain('fill="#');
  });
});

describe('svgIconRefs — the defs sheet carries only what is drawn', () => {
  it('inlines no symbol that no <use> references', () => {
    const k8s = renderSvg(sceneFromSnapshot(loadSnapshotFixture('k8s-cluster')));
    const symbols = [...k8s.matchAll(/<symbol id="([^"]*)"/g)].map((m) => m[1] ?? '');
    const used = new Set([...k8s.matchAll(/<use href="#([^"]*)"/g)].map((m) => m[1] ?? ''));
    expect(symbols.length).toBeGreaterThan(0);
    expect(symbols.filter((id) => !used.has(id))).toEqual([]);
  });
});

describe('svgDocumentSize — the size a raster has to fit', () => {
  it('reports the width and height the document announces', () => {
    const size = svgDocumentSize(awsScene);
    const root = /<svg[^>]*\swidth="([^"]*)"[^>]*\sheight="([^"]*)"/.exec(renderSvg(awsScene));
    expect(size.width).toBeCloseTo(Number.parseFloat(root?.[1] ?? ''), 2);
    expect(size.height).toBeCloseTo(Number.parseFloat(root?.[2] ?? ''), 2);
  });

  it('follows the padding the document is rendered with', () => {
    const padded = svgDocumentSize(awsScene, { padding: DEFAULT_PADDING + 10 });
    expect(padded.width).toBeCloseTo(svgDocumentSize(awsScene).width + 20, 6);
  });
});

describe('renderSvg — a container keeps its own name', () => {
  /** A VPC whose band reaches into the title strip, as ELK lays it out today. */
  const scene = (): SceneGraph => ({
    nodes: [
      {
        id: 'vpc',
        kind: 'network',
        rect: { x: 20, y: 30, w: 320, h: 300 },
        depth: 0,
        parentId: null,
        icon: 'lu:box',
        label: 'main',
        badges: [],
      },
      {
        id: 'a0',
        kind: 'instance',
        rect: { x: 40, y: 58, w: 120, h: 64 },
        depth: 1,
        parentId: 'vpc',
        icon: 'lu:box',
        label: 'a0',
        badges: [],
      },
    ],
    edges: [],
    bands: [{ containerId: 'vpc', zone: 'eu-west-1a', rect: { x: 28, y: 36, w: 300, h: 260 } }],
    bounds: { x: 20, y: 30, w: 320, h: 300 },
    projection: '2d',
  });

  const markup = renderSvg(scene());

  it('draws the container title after the band rectangle that would paint it out', () => {
    const band = markup.indexOf('<g class="cm-band" role="group"');
    const title = markup.indexOf('<text class="cm-title"');
    expect(band).toBeGreaterThan(-1);
    expect(title).toBeGreaterThan(band);
    expect(markup).toContain('>main</text>');
  });

  it('never prints the zone on the container title it shares a baseline with', () => {
    const titleX = Number(/<text class="cm-title" x="([\d.]+)" y="([\d.]+)"/.exec(markup)?.[1] ?? '0');
    const label = /<g class="cm-band-label"[\s\S]*?<text x="([\d.]+)" y="([\d.]+)"/.exec(markup);
    expect(label).not.toBeNull();
    // Same baseline row as the title (y=50 vs y=50), so the zone must start clear of it.
    expect(Number(label?.[2] ?? '0')).toBeCloseTo(50, 2);
    expect(Number(label?.[1] ?? '0')).toBeGreaterThan(titleX + 20);
  });

  it('drops the zone label rather than overprinting when nothing fits beside the title', () => {
    const base = scene();
    const narrow: SceneGraph = {
      ...base,
      nodes: base.nodes.map((node) => (node.id === 'vpc' ? { ...node, label: 'a-very-long-network-name-here' } : node)),
      bands: [{ containerId: 'vpc', zone: 'eu-west-1a', rect: { x: 28, y: 36, w: 160, h: 260 } }],
    };
    const drawn = renderSvg(narrow);
    expect(drawn).toContain('aria-label="Availability zone eu-west-1a"');
    expect(drawn).toContain('<g class="cm-band-labels" aria-hidden="true"></g>');
  });
});

describe('renderSvg — a drawing never renders like an observation', () => {
  const scene = withDrawnNodes(awsScene);
  const drawnIds = scene.nodes.flatMap((node) => (node.origin === 'drawn' ? [node.id] : []));
  const markup = renderSvg(scene, { snapshotId: 'snap-1', title: 'AWS small' });

  /** The opening `<g>` of the group that draws `id` plus the `<rect>` that gives it its boundary. */
  const chromeOf = (document: string, id: string): string => {
    const at = document.indexOf(`data-id="${id}"`);
    return at === -1 ? '' : document.slice(document.lastIndexOf('<g ', at), document.indexOf('/>', at) + 2);
  };

  it('marks a tile and a plane, so the check covers both shapes a node is drawn in', () => {
    expect(drawnIds.length).toBeGreaterThan(1);
    expect(markup).toContain('class="cm-node cm-manual"');
    expect(markup).toContain('class="cm-container cm-manual"');
  });

  it('gives every drawn node the manual class, a data-origin and a dashed boundary in the declared colour', () => {
    for (const id of drawnIds) {
      const chrome = chromeOf(markup, id);
      expect(chrome, id).toContain('cm-manual');
      expect(chrome, id).toContain('data-origin="drawn"');
      expect(chrome, id).toMatch(/stroke-dasharray="\d+ \d+"/);
      expect(chrome, id).toContain(`stroke="var(--cm-edge-declared, ${COLOR_TOKENS['edge-declared'] ?? ''})"`);
    }
  });

  it('renders no drawn node the way the same node renders when observed, and touches no observed one', () => {
    const observed = renderSvg(awsScene, { snapshotId: 'snap-1', title: 'AWS small' });
    expect(observed).not.toContain('cm-manual');
    expect(observed).not.toContain('data-origin=');
    for (const id of drawnIds) expect(chromeOf(markup, id), id).not.toBe(chromeOf(observed, id));
    for (const node of awsScene.nodes) {
      if (drawnIds.includes(node.id)) continue;
      expect(chromeOf(markup, node.id), node.id).toBe(chromeOf(observed, node.id));
    }
  });

  it('carries one hand-added pill per drawn node, in a layer painted after the edges', () => {
    const layer = markup.slice(markup.indexOf('<g class="cm-manual-layer"'), markup.indexOf('<g class="cm-overlay"'));
    expect(markup.indexOf('<g class="cm-manual-layer"')).toBeGreaterThan(markup.indexOf('<g class="cm-edges"'));
    expect(layer).toContain('data-layer="manual"');
    expect(layer.match(/<g class="cm-manual-pill"/g)).toHaveLength(drawnIds.length);
    expect(layer.match(/>hand-added<\/text>/g)).toHaveLength(drawnIds.length);
    for (const id of drawnIds) expect(layer, id).toContain(`data-node="${id}"`);
  });

  it('says it in the accessible name too, so a drawing is not a purely visual distinction', () => {
    for (const id of drawnIds) expect(chromeOf(markup, id), id).toMatch(/aria-label="[^"]*, hand-added"/);
  });

  it('paints the manual chrome through tokens only, and keeps the document deterministic and valid', async () => {
    const manual = markup.slice(markup.indexOf('<g class="cm-manual-layer"'), markup.indexOf('<g class="cm-overlay"'));
    for (const value of [...attrValues(manual, 'fill'), ...attrValues(manual, 'stroke')]) {
      expect(value === 'none' || value.startsWith('var(--cm-'), value).toBe(true);
    }
    expect(renderSvg(scene, { snapshotId: 'snap-1', title: 'AWS small' })).toBe(markup);
    await expect(validateSvgMarkup(markup)).resolves.toEqual([]);
  });

  it('emits no manual layer at all for a document with nothing drawn in it', () => {
    expect(renderSvg(awsScene)).not.toContain('cm-manual-layer');
  });
});

describe('renderSvg — the blueprint watermark', () => {
  const blueprint = renderSvg(awsScene, { blueprint: true, title: 'Payments rebuild' });

  it('burns the watermark into a blueprint document and marks the root', () => {
    expect(blueprint).toContain(BLUEPRINT_WATERMARK);
    expect(blueprint).toContain('<g class="cm-watermark"');
    expect(blueprint).toContain('data-blueprint="true"');
    expect(blueprint).toContain(`aria-label="${BLUEPRINT_WATERMARK}"`);
  });

  it('leaves an observed document unmarked', () => {
    expect(svg).not.toContain('cm-watermark');
    expect(svg).not.toContain('data-blueprint');
    expect(svg).not.toContain(BLUEPRINT_WATERMARK);
  });

  it('draws it last and outside the scene layer, so neither an overlay nor a pan can lose it', () => {
    const watermark = blueprint.indexOf('<g class="cm-watermark"');
    expect(watermark).toBeGreaterThan(blueprint.indexOf('<g class="cm-overlay"'));
    expect(blueprint.slice(watermark - 4, watermark)).toBe('</g>');
    expect(blueprint.slice(watermark)).not.toContain('id="scene"');
    expect(blueprint.endsWith('</g></svg>')).toBe(true);
  });

  it('sits in a corner of the document, inside the padded box', () => {
    const box = svgDocumentSize(awsScene);
    const plate = /<g class="cm-watermark"[^>]*><rect[^>]*\sx="(-?[\d.]+)" y="(-?[\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(blueprint);
    expect(plate).not.toBeNull();
    const [x, y, w, h] = [Number(plate?.[1]), Number(plate?.[2]), Number(plate?.[3]), Number(plate?.[4])];
    expect(x + w).toBeLessThanOrEqual(-DEFAULT_PADDING + box.width);
    expect(y + h).toBeLessThanOrEqual(-DEFAULT_PADDING + box.height);
    expect(x).toBeGreaterThan(-DEFAULT_PADDING + box.width / 2);
  });

  it('survives the flattening the PNG path applies, and passes the smoke', async () => {
    expect(inlineVarFallbacks(blueprint)).toContain(BLUEPRINT_WATERMARK);
    expect(inlineVarFallbacks(blueprint)).not.toContain('var(--cm-');
    expect(renderSvg(awsScene, { blueprint: true, title: 'Payments rebuild' })).toBe(blueprint);
    await expect(validateSvgMarkup(blueprint)).resolves.toEqual([]);
  });
});
