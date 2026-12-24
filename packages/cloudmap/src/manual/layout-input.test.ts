// SPDX-License-Identifier: MIT

/**
 * The whole path, end to end: `compose` -> `composedLayoutInput` -> `layout` -> `renderSvg`.
 *
 * This is the test that states the guarantee of ADR-15 on the render side. Everything
 * else about the manual layer can be right while a host still ships a map on which a
 * hand-drawn box is indistinguishable from a discovered one, because the chrome lives
 * in the SVG writer and the writer only ever sees a `SceneGraph`.
 */
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import { layout } from '../layout/pipeline.js';
import { contentHash } from '../model/ids.js';
import type { Snapshot } from '../model/snapshot.js';
import { assertIngestableSources } from '../protocol/ingest-guard.js';
import { renderSvg } from '../render/svg.js';
import { compose } from './compose.js';
import { composedLayoutInput } from './layout-input.js';
import { mintManualNodeId, mintOp } from './ops.js';
import type { ManualOpPayload } from './ops.js';
import type { ManualOp, ManualOpLog } from './schema.js';

const snapshot: Snapshot = loadSnapshotFixture('aws-small');

/** `prod-vpc`, the container the operator draws into, and `web-1`, the observation they rename. */
const VPC = '35msqswk5amtursscnaoudux23';
const WEB_1 = '6ypuex6yd2m3vbyu73g3nnxfh5';

const DRAWN_SCOPE = { provider: 'aws', account: '123456789012', region: 'eu-west-1' } as const;

let counter = 0;
const op = (payload: ManualOpPayload): ManualOp => {
  counter += 1;
  return mintOp(payload, { actor: 'ana', now: 1_767_225_600_000 + counter, opId: `op-${String(counter)}`, versionNonce: counter });
};

/** An id minted exactly as a host mints one, from a fixed `nativeId` so the test is reproducible. */
const drawnId = await mintManualNodeId('aws', '123456789012', 'manual:0192f0a0-0000-7000-8000-000000000001');

const RENAMED = 'payments-api';
const DRAWN_LABEL = 'planned cache';

const svgOf = async (log: ManualOpLog): Promise<string> => {
  const view = compose(snapshot.resources, snapshot.relationships, log);
  const input = composedLayoutInput(view, snapshot.relationships, { drawnScope: DRAWN_SCOPE });
  const { scene } = await layout(input, { engine: 'elk' });
  return renderSvg(scene, { snapshotId: snapshot.id, title: 'aws-small' });
};

/** The `<g>` element drawing one node, so an attribute can be attributed to the right box. */
const elementOf = (svg: string, id: string): string => svg.match(new RegExp(`<g[^>]*data-id="${id}"[^>]*>`))?.[0] ?? '';

const occurrences = (svg: string, needle: string): number => svg.split(needle).length - 1;

describe('a composed manual layer reaches the canvas as manual chrome', () => {
  const log: ManualOpLog = [
    op({ op: 'node.add', field: 'label', nodeId: drawnId, label: DRAWN_LABEL, kind: 'cache', parentId: VPC }),
    op({ op: 'node.rename', field: 'label', nodeId: WEB_1, label: RENAMED }),
  ];

  it('draws the hand-added node with manual chrome and every observation without it', async () => {
    const svg = await svgOf(log);

    expect(elementOf(svg, drawnId)).toContain('data-origin="drawn"');
    expect(occurrences(svg, 'data-origin="drawn"')).toBe(1);
    expect(occurrences(svg, 'hand-added')).toBeGreaterThan(0);
    expect(svg).toContain('cm-manual-layer');

    // The negative half, and the one that actually matters: NOTHING an agent
    // observed carries the mark, the renamed node included - an override is not an
    // assertion about the existence of the box, only about its label.
    for (const resource of snapshot.resources) expect(elementOf(svg, resource.id)).not.toContain('data-origin');
    expect(svg).toContain(RENAMED);
  });

  it('leaves an observation-only document free of every trace of the manual layer', async () => {
    const svg = await svgOf([]);

    expect(svg).not.toContain('data-origin');
    expect(svg).not.toContain('hand-added');
    expect(svg).not.toContain('cm-manual');
  });

  it('never touches the snapshot: the content hash is the same before and after', async () => {
    const before = await contentHash(snapshot);
    await svgOf(log);
    const after = await contentHash(snapshot);
    expect(after).toBe(before);
    expect(before).toBe(snapshot.id);
  });
});

describe('composedLayoutInput builds honest rows', () => {
  it('gives a drawn row `provenance.source: manual`, which the ingest guard then refuses', () => {
    const log: ManualOpLog = [op({ op: 'node.add', field: 'label', nodeId: drawnId, label: DRAWN_LABEL, parentId: VPC })];
    const view = compose(snapshot.resources, snapshot.relationships, log);
    const input = composedLayoutInput(view, snapshot.relationships, { drawnScope: DRAWN_SCOPE });

    const drawn = input.resources.find((resource) => resource.id === drawnId);
    expect(drawn?.provenance.source).toBe('manual');
    expect(drawn?.name).toBe(DRAWN_LABEL);
    expect(drawn?.parentId).toBe(VPC);
    expect(input.resources.filter((resource) => resource.provenance.source === 'manual')).toHaveLength(1);

    // The other half of the same rule: this row is exactly what a signed snapshot may
    // never carry (`MANUAL_SOURCE_NOT_INGESTABLE`).
    expect(() => assertIngestableSources({ resources: [...input.resources] })).toThrow(/MANUAL_SOURCE_NOT_INGESTABLE/);
    expect(() => assertIngestableSources({ resources: [...snapshot.resources] })).not.toThrow();
  });

  it('keeps an observation observed when the operator renames or reparents it', () => {
    const log: ManualOpLog = [op({ op: 'node.rename', field: 'label', nodeId: WEB_1, label: RENAMED })];
    const view = compose(snapshot.resources, snapshot.relationships, log);
    const input = composedLayoutInput(view, snapshot.relationships, { drawnScope: DRAWN_SCOPE });

    const web = input.resources.find((resource) => resource.id === WEB_1);
    expect(web?.name).toBe(RENAMED);
    expect(web?.provenance.source).toBe('aws-sdk');
    expect(input.resources).toHaveLength(snapshot.resources.length);
  });

  it('drops what the operator hid, nodes and edges alike', () => {
    const log: ManualOpLog = [op({ op: 'node.hide', field: 'hidden', nodeId: WEB_1, hidden: true })];
    const view = compose(snapshot.resources, snapshot.relationships, log);
    const input = composedLayoutInput(view, snapshot.relationships, { drawnScope: DRAWN_SCOPE });

    expect(input.resources.map((resource) => resource.id)).not.toContain(WEB_1);
    expect((input.relationships ?? []).some((edge) => edge.from === WEB_1 || edge.to === WEB_1)).toBe(false);
  });

  it('carries a drawn edge through as a `manual` relationship and keeps observed edges verbatim', () => {
    const log: ManualOpLog = [
      op({ op: 'node.add', field: 'label', nodeId: drawnId, label: DRAWN_LABEL, parentId: VPC }),
      op({ op: 'edge.add', relType: 'routes_to', from: WEB_1, to: drawnId }),
    ];
    const view = compose(snapshot.resources, snapshot.relationships, log);
    const edges = composedLayoutInput(view, snapshot.relationships, { drawnScope: DRAWN_SCOPE }).relationships ?? [];

    const drawnEdge = edges.find((edge) => edge.to === drawnId);
    expect(drawnEdge?.source).toBe('manual');
    expect(drawnEdge?.confidence).toBe('declared');
    for (const observed of snapshot.relationships) expect(edges).toContainEqual(observed);
  });
});
