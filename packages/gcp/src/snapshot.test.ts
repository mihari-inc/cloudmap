// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { validateSnapshot } from '@mihari/cloudmap';
import { buildPlan } from '@mihari/cloudmap/layout';

import { buildSnapshot, scopeRefs } from './snapshot.js';
import { NESTED_ASSETS, ORG_ID } from './__fixtures__/cai.js';

const OBSERVED_AT = '2026-09-08T00:00:00.000Z';

const snapshot = async () => await buildSnapshot(NESTED_ASSETS, { observedAt: OBSERVED_AT });

describe('buildSnapshot', () => {
  it('produces a snapshot the engine validates', async () => {
    const built = await snapshot();
    expect(() => validateSnapshot(built)).not.toThrow();
  });

  it('lists one scope per project, never per folder', async () => {
    const built = await snapshot();
    expect(built.scopes).toEqual([
      { provider: 'gcp', externalId: 'lantern-prod-01', name: 'lantern-prod-01' },
      { provider: 'gcp', externalId: 'lantern-stage-02', name: 'lantern-stage-02' },
    ]);
    expect(scopeRefs(NESTED_ASSETS).map((ref) => ref.externalId)).toEqual(['lantern-prod-01', 'lantern-stage-02']);
  });

  it('is content-addressed, so an unchanged estate hashes identically', async () => {
    const [a, b] = await Promise.all([snapshot(), snapshot()]);
    expect(a.id).toBe(b.id);
    expect(a.id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('counts the synthesised scopes in its stats', async () => {
    const built = await snapshot();
    expect(built.stats.resources).toBe(built.resources.length);
    expect(built.stats.byKind['account']).toBe(2);
    expect(built.stats.byKind['folder']).toBe(3);
    expect(built.stats.byKind['organization']).toBe(1);
  });

  it('reports coverage for every service it read', async () => {
    const built = await snapshot();
    expect(built.coverage.map((row) => row.service)).toEqual(['cloudresourcemanager', 'compute', 'container', 'run', 'sqladmin', 'storage']);
    expect(built.coverage.every((row) => row.provider === 'gcp')).toBe(true);
  });

  it('carries a collector-reported failure through untouched', async () => {
    const built = await buildSnapshot(NESTED_ASSETS, {
      observedAt: OBSERVED_AT,
      coverage: [{ provider: 'gcp', service: 'bigquery', status: 'denied', error: 'cloudasset.assets.searchAllResources denied' }],
    });
    expect(built.coverage.find((row) => row.service === 'bigquery')?.status).toBe('denied');
  });
});

describe('Group By project', () => {
  it('draws every asset inside the project of its ancestry', async () => {
    const built = await snapshot();
    const plan = buildPlan({
      resources: [...built.resources],
      relationships: [...built.relationships],
      view: { name: 'by project', filter: '', groupBy: ['project'], projection: '2d', excludedKinds: [] },
    });
    const byId = new Map(plan.nodes.map((node) => [node.id, node]));
    const instance = plan.nodes.find((node) => node.label === 'api-01');
    const group = instance?.parentId === undefined || instance.parentId === null ? undefined : byId.get(instance.parentId);
    expect(group?.label).toBe('lantern-prod-01');
  });

  it('nests those projects under their folders when grouped by folder first', async () => {
    const built = await snapshot();
    const plan = buildPlan({
      resources: [...built.resources],
      relationships: [...built.relationships],
      view: { name: 'by folder', filter: '', groupBy: ['folder', 'project'], projection: '2d', excludedKinds: [] },
    });
    const byId = new Map(plan.nodes.map((node) => [node.id, node]));
    const sql = plan.nodes.find((node) => node.label === 'orders-stage');
    const project = sql?.parentId === undefined || sql.parentId === null ? undefined : byId.get(sql.parentId);
    const folder = project?.parentId === undefined || project.parentId === null ? undefined : byId.get(project.parentId);
    expect(project?.label).toBe('lantern-stage-02');
    expect(folder?.label).toBe('9911223344');
    expect(ORG_ID).toBe('700100200300');
  });
});
