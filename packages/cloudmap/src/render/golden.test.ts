// SPDX-License-Identifier: MIT

/**
 * Golden renders. Every scene is built by hand (see `./testing.ts`) so a golden
 * only moves when the renderer changes. Refresh them with `UPDATE_GOLDEN=1`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import { renderD2 } from './d2.js';
import type { DrawioOptions } from './drawio.js';
import { renderDrawio } from './drawio.js';
import { renderJson } from './json.js';
import { renderMermaid } from './mermaid.js';
import type { SceneGraph } from './scene.js';
import { renderSvg } from './svg.js';
import { HAS_XMLLINT, hostileScene, iconsForSnapshot, providerOfSnapshot, sceneFromSnapshot, validateSvgMarkup, withDrawnNodes, xsdErrors } from './testing.js';

const GOLDEN_DIR = fileURLToPath(new URL('../../../../fixtures/golden/render/', import.meta.url));
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

interface GoldenCase {
  readonly name: string;
  readonly scene: SceneGraph;
  /** Stencil family hook of the draw.io writer; the hostile scene has no snapshot behind it. */
  readonly providerOf?: DrawioOptions['providerOf'];
}

/**
 * Awaited, because a fixture's icon refs are decided BEFORE the scene exists.
 *
 * `mixed-declared` holds an Azure VM and a Google Cloud instance, and those two type
 * tables are loaded on demand (`../registry/lazy.ts`). This is the same order the real
 * pipeline runs in — `layout()` awaits the tables of the providers its estate contains,
 * then builds the plan synchronously — so a golden that stays byte-identical here is
 * evidence the split changed nothing a host can see.
 */
const snapshotCase = async (name: string): Promise<GoldenCase> => {
  const snapshot = loadSnapshotFixture(name);
  return { name, scene: sceneFromSnapshot(snapshot, await iconsForSnapshot(snapshot)), providerOf: providerOfSnapshot(snapshot) };
};

const CASES: readonly GoldenCase[] = [
  ...(await Promise.all([snapshotCase('aws-small'), snapshotCase('k8s-cluster'), snapshotCase('mixed-declared')])),
  { name: 'hostile-names', scene: hostileScene() },
];

/**
 * The committed golden, or the freshly written one under `UPDATE_GOLDEN=1` — the
 * test compares afterwards either way. A missing fixture is never written back:
 * a golden lost to a delete, a merge or a `.gitignore` must fail the run, not
 * silently become the new baseline.
 */
const golden = (file: string, actual: string): string => {
  const path = `${GOLDEN_DIR}${file}`;
  if (UPDATE) {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(path, actual, 'utf8');
  }
  return readFileSync(path, 'utf8');
};

it.skipIf(UPDATE)('fails loudly when a golden fixture is missing instead of writing a new baseline', () => {
  const missing = 'missing-on-purpose.svg';
  expect(() => golden(missing, '<svg/>')).toThrow();
  expect(existsSync(`${GOLDEN_DIR}${missing}`)).toBe(false);
});

describe.each(CASES)('golden render — $name', ({ name, scene, providerOf }) => {
  const options = { snapshotId: `fixture-${name}`, title: name } as const;
  const drawioOptions: DrawioOptions = { ...options, providerOf };

  it('matches the committed golden SVG', async () => {
    const svg = renderSvg(scene, options);
    expect(svg).toBe(golden(`${name}.svg`, svg));
    await expect(validateSvgMarkup(svg)).resolves.toEqual([]);
  });

  it('matches the committed golden JSON', () => {
    const json = renderJson(scene, { snapshotId: `fixture-${name}`, pretty: true });
    expect(json).toBe(golden(`${name}.json`, json));
  });

  it('matches the committed golden draw.io document', () => {
    const drawio = renderDrawio(scene, drawioOptions);
    expect(drawio).toBe(golden(`${name}.drawio`, drawio));
  });

  it.skipIf(!HAS_XMLLINT)('the draw.io golden validates against the mxfile schema', () => {
    expect(xsdErrors(golden(`${name}.drawio`, renderDrawio(scene, drawioOptions)), name)).toBe('');
  });

  it('matches the committed golden D2 document', () => {
    const d2 = renderD2(scene, options);
    expect(d2).toBe(golden(`${name}.d2`, d2));
  });

  it('matches the committed golden Mermaid document', () => {
    const mermaid = renderMermaid(scene, options);
    expect(mermaid).toBe(golden(`${name}.mmd`, mermaid));
  });

  it('renders twice byte for byte', () => {
    expect(renderSvg(scene, options)).toBe(renderSvg(scene, options));
    expect(renderJson(scene)).toBe(renderJson(scene));
    expect(renderDrawio(scene, drawioOptions)).toBe(renderDrawio(scene, drawioOptions));
    expect(renderD2(scene, options)).toBe(renderD2(scene, options));
    expect(renderMermaid(scene, options)).toBe(renderMermaid(scene, options));
  });
});

/**
 * The isometric goldens: the SAME scenes, projected.
 *
 * One file per fixture per projection is the only way a reviewer can see, in a
 * diff, that the 2D/ISO switch changes the picture rather than a field on a
 * struct - which is exactly what it did before this renderer existed.
 */
describe.each(CASES)('golden isometric render — $name', ({ name, scene }) => {
  const isometric: SceneGraph = { ...scene, projection: 'iso' };
  const options = { snapshotId: `fixture-${name}`, title: name } as const;

  it('matches the committed golden SVG', async () => {
    const svg = renderSvg(isometric, options);
    expect(svg).toBe(golden(`${name}.iso.svg`, svg));
    await expect(validateSvgMarkup(svg)).resolves.toEqual([]);
  });

  it('renders the projection the scene asks for, not the one it was laid out in', () => {
    const flat = renderSvg(scene, options);
    const projected = renderSvg(isometric, options);
    expect(projected).not.toBe(flat);
    expect(projected).toContain('data-projection="iso"');
    expect(flat).not.toContain('data-projection=');
    // Same estate, same nodes, same ids: only the geometry moved.
    expect(projected.match(/\sdata-id="/g)?.length).toBe(flat.match(/\sdata-id="/g)?.length);
  });

  it('renders twice byte for byte', () => {
    expect(renderSvg(isometric, options)).toBe(renderSvg(isometric, options));
  });
});

/**
 * The drawn-node goldens. `withDrawnNodes` marks every other node of a fixture as
 * an assertion, so each file shows drawn and observed chrome side by side in ONE
 * document — the only form in which a golden can show a reviewer, at a glance,
 * that a drawing never renders like an observation (ADR-15).
 */
describe.each(CASES)('golden drawn-node chrome — $name', ({ name, scene }) => {
  const drawn = withDrawnNodes(scene);
  const options = { snapshotId: `fixture-${name}`, title: name } as const;

  it('matches the committed golden SVG', async () => {
    const svg = renderSvg(drawn, options);
    expect(svg).toBe(golden(`${name}.manual.svg`, svg));
    await expect(validateSvgMarkup(svg)).resolves.toEqual([]);
  });

  it('renders every drawn node unlike the observation of the same node, twice over', () => {
    const svg = renderSvg(drawn, options);
    const observed = renderSvg(scene, options);
    expect(svg).not.toBe(observed);
    expect(svg).toContain('class="cm-manual-layer" data-layer="manual"');
    expect(svg).toContain('data-origin="drawn"');
    expect(observed).not.toContain('cm-manual');
    expect(observed).not.toContain('data-origin=');
    expect(renderSvg(drawn, options)).toBe(svg);
  });
});
