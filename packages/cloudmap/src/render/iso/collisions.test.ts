// SPDX-License-Identifier: MIT

/**
 * The overprinting gate.
 *
 * WHY THIS FILE EXISTS. This renderer has shipped label-on-label printing three
 * separate times - AZ band labels struck through by edges, overlay pills 394 px
 * wide over a 120 px tile, blueprint labels running out of their cells - and each
 * time the fix was eyeballed on one picture and each time it came back somewhere
 * else. Eyes do not scale to 119 labels. So this measures: every `<text>` a dense
 * isometric document emits is turned back into a box and every pair is compared.
 *
 * WHY THE BOX IS COMPUTED, NOT MEASURED. `getBBox` is userspace and lies across a
 * transformed group; `getBoundingClientRect` needs a real browser, which this
 * package does not depend on. The isometric writer emits NO transform on any text
 * (`./labels.ts` pins that, and {@link noTransforms} re-pins it here), so a text's
 * screen box IS its userspace box up to one uniform document scale - and an
 * overlap FRACTION is invariant under a uniform scale. The width comes from
 * `../metrics.ts`, the same advance-width table `fitText` truncates against and
 * the PNG path rasterises with, so the gate and the fitting can never disagree.
 */
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../../graph/testing.js';
import { measureText } from '../metrics.js';
import type { SceneGraph, SceneNode } from '../scene.js';
import { sceneBounds } from '../scene.js';
import { renderSvg } from '../svg.js';
import { HAND_LAYOUT, hostileScene, sceneFromSnapshot, withDrawnNodes } from '../testing.js';

/**
 * The gate. ZERO pairs of drawn text may overlap by more than this fraction of
 * the smaller of the two boxes.
 *
 * It is 12 %, not 0 %, and the number is measured rather than chosen. Two things
 * put a floor under it. The box model is generous: a run's height is ascent plus
 * descent around the baseline (see {@link HEIGHT_EM}) and its width carries the
 * {@link FONT_SLACK} allowance, so labels that merely sit on consecutive rows
 * already touch here before they touch on screen. And one honest residual reaches
 * it - the zone label of a container and the zone label of the container nested
 * immediately inside it, both reading the same AZ name, whose plane corners land
 * 61 px apart while the chips are 62 px wide, so the nearer chip clips the far
 * one's last glyph. `./labels.ts` records the three placements that were measured
 * against that tenth and what each of them broke instead.
 *
 * What this gate exists to stop is an order of magnitude away from 12 %: the
 * defect it was written for measured 28 pairs over 25 % and 13 over 41 %, with a
 * container title covering more than half of another container title, and running
 * it against that renderer flags 48 pairs on the dense fixture at up to 0.96 - a
 * count printed dead centre of a name.
 */
const MAX_OVERLAP = 0.12;

/** Ascent above the baseline and full line box, in em, of the bundled font. */
const ASCENT_EM = 0.8;
const HEIGHT_EM = 1.2;

/**
 * How much wider a run may come out on screen than `measureText` says.
 *
 * The SVG is drawn in the HOST's font stack (`var(--cm-font, ui-sans-serif, …)`),
 * while `../metrics.ts` is the `hmtx` table of the bundled Atkinson Hyperlegible
 * the PNG path rasterises with. Those are not the same font, and they are not the
 * same width: measured in a real browser over the seeded estate and the hostile
 * fixture, the host's default sans ran 1.03 to 1.31 times the table's prediction,
 * median 1.10. A gate that assumed the table exactly would pass a layout that
 * overprints on every machine but this one, which is precisely how the last round
 * of this defect got signed off - so every box is inflated by the worst ratio
 * seen, about its own anchor, before any pair is compared.
 */
const FONT_SLACK = 1.3;

interface TextBox {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const unescapeXml = (value: string): string =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');

const attrOf = (tag: string, name: string): string | undefined => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];

/** Every drawn text of a document as a box, in the document's own units. */
export const textBoxes = (markup: string): readonly TextBox[] =>
  [...markup.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].flatMap((match) => {
    const [, attrs = '', body = ''] = match;
    const text = unescapeXml(body);
    const font = Number(attrOf(attrs, 'font-size') ?? 0);
    if (text.length === 0 || font === 0) return [];
    const w = measureText(text, font) * FONT_SLACK;
    const anchor = attrOf(attrs, 'text-anchor') ?? 'start';
    const x = Number(attrOf(attrs, 'x') ?? 0);
    const y = Number(attrOf(attrs, 'y') ?? 0);
    const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    return [{ text, x: left, y: y - font * ASCENT_EM, w, h: font * HEIGHT_EM }];
  });

interface Collision {
  readonly fraction: number;
  readonly a: string;
  readonly b: string;
}

/** Every pair of boxes that overlaps, worst first, as a fraction of the SMALLER box. */
export const collisions = (boxes: readonly TextBox[]): readonly Collision[] => {
  const found: Collision[] = [];
  boxes.forEach((a, index) => {
    for (const b of boxes.slice(index + 1)) {
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox <= 0 || oy <= 0) continue;
      found.push({ fraction: (ox * oy) / Math.min(a.w * a.h, b.w * b.h), a: a.text, b: b.text });
    }
  });
  return [...found].sort((p, q) => q.fraction - p.fraction);
};

const iso = (scene: SceneGraph): SceneGraph => ({ ...scene, projection: 'iso' });

/**
 * The dense case, and the one that matters: a tight grid of small tiles whose names
 * are all longer than the tiles are wide, every one of them badged, half of them
 * hand-added.
 *
 * The shipped fixtures are small and their names are short, so they pass a collision
 * gate by luck. A real estate is 120 boxes packed at the layout's minimum gap with
 * 40-character resource names on them - which is where every label defect this
 * renderer has shipped was actually found. Built here rather than loaded so the gate
 * keeps biting when a fixture is edited.
 */
const denseScene = (columns: number, rows: number): SceneGraph => {
  const { tileW, tileH, gap, pad, header } = HAND_LAYOUT;
  const leaves: SceneNode[] = Array.from({ length: columns * rows }, (_, index) => ({
    id: `dense-${String(index).padStart(3, '0')}`,
    kind: 'instance',
    rect: {
      x: pad + (index % columns) * (tileW + gap),
      y: header + pad + Math.floor(index / columns) * (tileH + gap),
      w: tileW,
      h: tileH,
    },
    depth: 1,
    parentId: 'dense-root',
    icon: 'lu:box',
    label: `prod-eu-west-1-payments-api-green-${String(index).padStart(4, '0')}`,
    badges: [
      { kind: 'tag', label: `env=production-${String(index)}` },
      { kind: 'exposure', label: 'public', severity: 'degraded' as const },
    ],
    status: 'ok' as const,
  }));
  const root: SceneNode = {
    id: 'dense-root',
    kind: 'network',
    rect: { x: 0, y: 0, w: pad * 2 + columns * (tileW + gap) - gap, h: header + pad * 2 + rows * (tileH + gap) },
    depth: 0,
    parentId: null,
    icon: 'lu:box',
    label: 'acme-production-eu-west-1-shared-services-vpc',
    badges: [],
  };
  const nodes = [root, ...leaves];
  return {
    nodes,
    edges: [],
    bands: [{ containerId: root.id, zone: 'eu-west-1a-availability-zone', rect: { x: pad / 2, y: header, w: root.rect.w - pad, h: tileH + gap } }],
    bounds: sceneBounds(nodes),
    projection: 'iso',
  };
};

/** The dense fixtures: nested containers, hostile names, badges and hand-added pills. */
const CASES: ReadonlyArray<{ readonly name: string; readonly scene: SceneGraph }> = [
  { name: 'aws-small', scene: iso(sceneFromSnapshot(loadSnapshotFixture('aws-small'))) },
  { name: 'k8s-cluster', scene: iso(sceneFromSnapshot(loadSnapshotFixture('k8s-cluster'))) },
  { name: 'mixed-declared', scene: iso(sceneFromSnapshot(loadSnapshotFixture('mixed-declared'))) },
  { name: 'hostile-names', scene: iso(hostileScene()) },
  { name: 'aws-small drawn', scene: iso(withDrawnNodes(sceneFromSnapshot(loadSnapshotFixture('aws-small')))) },
  { name: 'hostile-names drawn', scene: iso(withDrawnNodes(hostileScene())) },
  { name: 'dense 6x5', scene: denseScene(6, 5) },
  { name: 'dense 6x5 drawn', scene: withDrawnNodes(denseScene(6, 5)) },
  { name: 'dense 12x9 drawn', scene: withDrawnNodes(denseScene(12, 9)) },
];

/** Readable failure: which names printed through which, and by how much. */
const report = (list: readonly Collision[]): string =>
  list
    .slice(0, 8)
    .map((item) => `${item.fraction.toFixed(2)} "${item.a}" X "${item.b}"`)
    .join('\n');

/**
 * Nothing that carries or contains text may carry a transform - only `<use>`, which
 * is how a vendor icon is laid onto the projected floor. The computed box above is
 * the screen box only while this holds.
 */
const noTransforms = (markup: string): void => {
  const carriers = [...markup.replace(/<defs>[\s\S]*?<\/defs>/, '').matchAll(/<(\w+)[^>]*\stransform="/g)].map((m) => m[1]);
  expect([...new Set(carriers)].sort()).toEqual(carriers.length === 0 ? [] : ['use']);
};

describe.each(CASES)('isometric overprinting — $name', ({ scene }) => {
  const markup = renderSvg(scene, { title: 'collisions' });

  it('draws every text without a transform, so a computed box is the screen box', () => {
    noTransforms(markup);
  });

  it(`prints no name through another by more than ${String(Math.round(MAX_OVERLAP * 100))}% of the smaller one`, () => {
    const boxes = textBoxes(markup);
    expect(boxes.length).toBeGreaterThan(2);
    const worst = collisions(boxes).filter((item) => item.fraction > MAX_OVERLAP);
    expect(worst.length, `${String(worst.length)} overprinted pairs:\n${report(worst)}`).toBe(0);
  });

  it('keeps every drawn text inside the document viewBox', () => {
    const [vx = 0, vy = 0, vw = 0, vh = 0] = (/viewBox="([^"]+)"/.exec(markup)?.[1] ?? '').split(/\s+/).map(Number);
    for (const box of textBoxes(markup)) {
      expect(box.x, box.text).toBeGreaterThanOrEqual(vx - 1);
      expect(box.x + box.w, box.text).toBeLessThanOrEqual(vx + vw + 1);
      expect(box.y, box.text).toBeGreaterThanOrEqual(vy - 1);
      expect(box.y + box.h, box.text).toBeLessThanOrEqual(vy + vh + 1);
    }
  });
});
