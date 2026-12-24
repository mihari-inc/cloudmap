// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { ALL_RESOURCES, CONTAINERS_PAGE } from './__fixtures__/arg.js';
import { newContext, normalizeRow } from './normalize.js';
import { buildIndex, deriveRelationships } from './relations.js';
import type { Resource } from '@mihari/cloudmap';

const OBSERVED = '2026-09-15T10:00:00.000Z';

const normalized = async (): Promise<{ readonly resources: readonly Resource[]; readonly edges: ReturnType<typeof deriveRelationships> }> => {
  const context = newContext({ observedAt: OBSERVED });
  const rows = [...CONTAINERS_PAGE, ...ALL_RESOURCES];
  const resources = await Promise.all(rows.map(async (row) => await normalizeRow(row, context)));
  return { resources, edges: deriveRelationships(rows, buildIndex(resources)) };
};

const idOfName = (resources: readonly Resource[], name: string): string => resources.find((r) => r.name === name)?.id ?? '';
const edgeBetween = (edges: ReturnType<typeof deriveRelationships>, from: string, to: string) => edges.find((edge) => edge.from === from && edge.to === to);

describe('deriveRelationships', () => {
  it('attaches a network interface to its subnet', async () => {
    const { resources, edges } = await normalized();
    expect(edgeBetween(edges, idOfName(resources, 'web-01-nic'), idOfName(resources, 'app'))?.type).toBe('attached_to');
  });

  it('exposes a network interface through its public IP', async () => {
    const { resources, edges } = await normalized();
    expect(edgeBetween(edges, idOfName(resources, 'web-01-nic'), idOfName(resources, 'web-01-ip'))?.type).toBe('exposes');
  });

  it('secures a network interface by its network security group', async () => {
    const { resources, edges } = await normalized();
    expect(edgeBetween(edges, idOfName(resources, 'web-01-nic'), idOfName(resources, 'web-nsg'))?.type).toBe('secured_by');
  });

  it('attaches a virtual machine to its network interface and its managed disk', async () => {
    const { resources, edges } = await normalized();
    const vm = idOfName(resources, 'web-01');
    expect(edgeBetween(edges, vm, idOfName(resources, 'web-01-nic'))?.type).toBe('attached_to');
    expect(edgeBetween(edges, vm, idOfName(resources, 'web-01-os'))?.type).toBe('attached_to');
  });

  it('attaches a delegated database to the subnet it is injected into', async () => {
    const { resources, edges } = await normalized();
    expect(edgeBetween(edges, idOfName(resources, 'shop-db'), idOfName(resources, 'app'))?.type).toBe('attached_to');
  });

  it('marks every derived edge as authoritative and sourced from ARG', async () => {
    const { edges } = await normalized();
    expect(edges.length).toBeGreaterThan(0);
    for (const edge of edges) {
      expect(edge.source).toBe('azure-arg');
      expect(edge.confidence).toBe('authoritative');
      expect(edge.key).toBe(`${edge.type}|${edge.from}|${edge.to}`);
    }
  });

  it('never emits an edge to a resource the discovery did not see', async () => {
    const context = newContext({ observedAt: OBSERVED });
    const only = [ALL_RESOURCES.find((row) => row.name === 'web-01-nic')!];
    const resources = await Promise.all(only.map(async (row) => await normalizeRow(row, context)));
    // The NIC references a subnet, a public IP and an NSG, none of which are in
    // this batch: a dangling edge would fail snapshot validation downstream.
    expect(deriveRelationships(only, buildIndex(resources))).toEqual([]);
  });

  it('emits each edge once, even when both ends state the relation', async () => {
    const { edges } = await normalized();
    expect(new Set(edges.map((edge) => edge.key)).size).toBe(edges.length);
  });
});
