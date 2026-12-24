// SPDX-License-Identifier: MIT
/**
 * THE ZERO-NEW-CODE PROOF.
 *
 * Containment, the resource index, the filter grammar, Group By, layout, the SVG writer,
 * the icon chain and the type registry all run on a `Blueprint` with NO new code, because
 * every one of them is typed on `Resource` and `Relationship` — and `schema.ts` reuses
 * those two model schemas VERBATIM rather than forking a friendlier authoring shape.
 *
 * One test per module, each calling the module's real entry point with the document's own
 * arrays handed straight in. No adapter, no mapper, no `blueprintToResources()`: if any of
 * these ever needs one, the reuse claim was false and this file stops compiling.
 */
import { describe, expect, it } from 'vitest';

import { compileFilter, matchFilter } from '../filter/index.js';
import { buildContainment } from '../graph/containment.js';
import { buildResourceIndex } from '../graph/resource-index.js';
import { resolveIcon } from '../icons/index.js';
import { ICON_REF_PATTERN } from '../icons/symbol.js';
import { buildPlan, layout } from '../layout/index.js';
import type { Resource } from '../model/resource.js';
import type { View } from '../model/view.js';
import { defaultRegistry, resolveType } from '../registry/index.js';
import { renderSvg } from '../render/index.js';
import * as blueprint from './index.js';
import { addNode, seedBlueprint } from './index.js';
import { bpId, blueprintRelationships, blueprintResources, makeBox } from './testing.js';
import { makeResource } from '../graph/testing.js';

const VPC = bpId('a');
const WEB = bpId('b');
const DB = bpId('c');

const database = makeResource({ id: DB, provider: 'aws', type: 'AWS::RDS::DBInstance', kind: 'database', category: 'database', name: 'planned-db', parentId: VPC });

const authored = async () =>
  addNode(
    await seedBlueprint({
      from: 'blank',
      name: 'Payments rebuild',
      at: '2026-09-14T08:00:00.000Z',
      source: { resources: blueprintResources(), relationships: blueprintRelationships() },
      positions: { [VPC]: { x: 0, y: 0, width: 400, height: 300 }, [WEB]: { x: 20, y: 40, width: 160, height: 80 } },
    }),
    database,
    makeBox({ x: 220, y: 40 }),
  );

/** The document's own row for `id`; every module below is handed this object with nothing wrapped around it. */
const rowOf = (doc: { readonly resources: readonly Resource[] }, id: string): Resource => doc.resources.find((r) => r.id === id) as Resource;

const VIEW: View = { name: 'all', filter: '', groupBy: [], projection: '2d', excludedKinds: [] };

describe('a blueprint runs through the engine as it is', () => {
  it('ships no adapter of its own — the reuse is the point', () => {
    for (const name of ['toResources', 'blueprintToResources', 'asLayoutInput', 'toLayoutInput', 'toScene']) expect(blueprint).not.toHaveProperty(name);
  });

  it('buildContainment derives the parent tree from the drawn parentIds', async () => {
    const doc = await authored();
    const parents = buildContainment(doc.resources, doc.relationships);
    expect(parents.get(WEB)).toBe(VPC);
    expect(parents.get(DB)).toBe(VPC);
    expect(parents.get(VPC)).toBeNull();
  });

  it('buildResourceIndex indexes drawn resources by id, name and native id', async () => {
    const doc = await authored();
    const index = buildResourceIndex(doc.resources);
    expect(index.byId.get(DB)?.name).toBe('planned-db');
    expect(index.byName.get('planned-web')).toEqual([WEB]);
    expect(index.byNativeId.get(DB)).toEqual([DB]);
  });

  it('the filter grammar matches drawn resources like any other', async () => {
    const doc = await authored();
    expect(doc.resources.filter(compileFilter('kind=database')).map((r) => r.id)).toEqual([DB]);
    expect(matchFilter('kind=network AND name=planned-vpc', rowOf(doc, VPC))).toBe(true);
    expect(matchFilter('kind=instance', rowOf(doc, VPC))).toBe(false);
  });

  it('buildPlan groups and nests a blueprint with no conversion step', async () => {
    const doc = await authored();
    const plan = buildPlan({ resources: doc.resources, relationships: doc.relationships, view: { ...VIEW, groupBy: ['region'] } });
    expect(plan.nodes.map((n) => n.id)).toEqual(expect.arrayContaining([VPC, WEB, DB]));
    expect(plan.nodes.find((n) => n.id === WEB)?.parentId).toBe(VPC);
  });

  it('layout() accepts one and returns a scene (the pass a seeded document does not need again)', async () => {
    const doc = await authored();
    const result = await layout({ resources: doc.resources, relationships: doc.relationships, view: VIEW });
    expect(result.scene.nodes.map((n) => n.id)).toEqual(expect.arrayContaining([VPC, WEB, DB]));
    expect(result.scene.bounds.w).toBeGreaterThan(0);
  });

  it('renderSvg writes the scene of a blueprint', async () => {
    const doc = await authored();
    const { scene } = await layout({ resources: doc.resources, relationships: doc.relationships, view: VIEW });
    const svg = renderSvg(scene, { title: 'Payments rebuild' });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('planned-db');
  });

  it('the icon chain resolves a drawn resource straight from the resource object', async () => {
    const doc = await authored();
    const icon = resolveIcon(rowOf(doc, DB));
    expect(icon.ref).toMatch(ICON_REF_PATTERN);
    expect(icon.symbol.body.length).toBeGreaterThan(0);
  });

  it('the type registry resolves a drawn type, because a drawn type is a provider-native type', async () => {
    const doc = await authored();
    expect(resolveType('aws', rowOf(doc, WEB).type).kind).toBe('instance');
    expect(defaultRegistry.lookup('aws', 'AWS::RDS::DBInstance')?.kind).toBe('database');
  });
});
