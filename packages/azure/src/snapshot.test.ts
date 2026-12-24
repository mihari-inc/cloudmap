// SPDX-License-Identifier: MIT
import { validateSnapshot } from '@mihari/cloudmap';
import { buildMemberships, resolveGroupValues } from '@mihari/cloudmap/layout';
import type { GroupContext } from '@mihari/cloudmap/layout';
import { describe, expect, it } from 'vitest';

import { ALL_RESOURCES, CONTAINERS_PAGE, SUB_A } from './__fixtures__/arg.js';
import { buildSnapshot } from './snapshot.js';

const OBSERVED = '2026-09-15T10:00:00.000Z';
const snapshot = async () => await buildSnapshot([...CONTAINERS_PAGE, ...ALL_RESOURCES], { observedAt: OBSERVED });

describe('buildSnapshot', () => {
  it('produces a snapshot the engine validates', async () => {
    const result = validateSnapshot(await snapshot());
    expect(result.schema).toBe('cloudmap.snapshot/v1');
  });

  it('has one row per ARG row and is stamped at the observation instant', async () => {
    const built = await snapshot();
    expect(built.resources).toHaveLength(CONTAINERS_PAGE.length + ALL_RESOURCES.length);
    expect(built.takenAt).toBe(OBSERVED);
    expect(built.kind).toBe('live');
  });

  it('hashes identically for an unchanged estate, so two pushes coalesce', async () => {
    expect((await snapshot()).id).toBe((await snapshot()).id);
  });

  it('lists the subscription it discovered as a scope', async () => {
    const built = await snapshot();
    expect(built.scopes).toEqual([{ provider: 'azure', externalId: SUB_A, name: 'shop-production' }]);
  });

  it('reports coverage per ARM namespace', async () => {
    const built = await snapshot();
    const services = built.coverage.map((row) => row.service);
    expect(services).toContain('compute');
    expect(services).toContain('network');
    expect(built.coverage.every((row) => row.provider === 'azure')).toBe(true);
  });

  it('roots the tree at the subscription and nests the resource groups under it', async () => {
    const built = await snapshot();
    const byName = new Map(built.resources.map((row) => [row.name, row]));
    expect(byName.get('shop-production')?.parentId).toBeNull();
    expect(byName.get('shop-eu')?.parentId).toBe(byName.get('shop-production')?.id);
    expect(byName.get('web-01')?.parentId).toBe(byName.get('shop-eu')?.id);
  });
});

describe('Group By resource group', () => {
  /** The context `resolveGroupValues` needs, built from a finished snapshot. */
  const contextOf = (built: Awaited<ReturnType<typeof snapshot>>): GroupContext => ({
    byId: new Map(built.resources.map((row) => [row.id, row])),
    parentOf: new Map(built.resources.map((row) => [row.id, row.parentId])),
    memberships: buildMemberships(built.relationships),
    scopeOwners: new Map(),
  });

  it('puts every resource under the resource group that contains it', async () => {
    const built = await snapshot();
    const context = contextOf(built);
    const byName = new Map(built.resources.map((row) => [row.name, row]));
    const groupOf = (name: string): string | undefined =>
      resolveGroupValues(context, 'resource_group', byName.get(name)!)[0]?.label;

    expect(groupOf('web-01')).toBe('shop-eu');
    expect(groupOf('shop-db')).toBe('shop-eu');
    expect(groupOf('vnet-a')).toBe('shop-net');
    // A subnet is nested under its vnet, so the group has to be reached by
    // walking the whole way up the tree, not by reading the row's own fields.
    expect(groupOf('app')).toBe('shop-net');
  });

  it('gives the two resource groups of the estate distinct group ids', async () => {
    const built = await snapshot();
    const context = contextOf(built);
    const byName = new Map(built.resources.map((row) => [row.name, row]));
    const idOfGroup = (name: string): string | undefined => resolveGroupValues(context, 'resource_group', byName.get(name)!)[0]?.id;

    expect(idOfGroup('web-01')).not.toBe(idOfGroup('vnet-a'));
    expect(new Set(built.resources.filter((row) => row.kind === 'resource_group').map((row) => row.id)).size).toBe(2);
  });
});
