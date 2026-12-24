// SPDX-License-Identifier: MIT
import { buildResourceIndex, linkEntity } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { CONTAINERS_PAGE, RESOURCES_PAGE_1, RESOURCES_PAGE_2, SUB_A } from './__fixtures__/arg.js';
import { newContext, normalizeRow } from './normalize.js';
import type { ArgRow } from './types.js';

const OBSERVED = '2026-09-15T10:00:00.000Z';
const context = () => newContext({ observedAt: OBSERVED });
const find = (rows: readonly ArgRow[], name: string): ArgRow => rows.find((row) => row.name === name) as ArgRow;

describe('normalizeRow', () => {
  it('maps an ARG row onto the engine model with its registry kind', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());

    expect(vm.provider).toBe('azure');
    expect(vm.type).toBe('microsoft.compute/virtualmachines');
    expect(vm.kind).toBe('instance');
    expect(vm.category).toBe('compute');
    expect(vm.service).toBe('compute');
    expect(vm.name).toBe('web-01');
    expect(vm.provenance).toEqual({ source: 'azure-arg', observedAt: OBSERVED });
  });

  it('lower-cases the ARM id, so two spellings of one resource hash alike', async () => {
    const row = find(RESOURCES_PAGE_2, 'web-01');
    const lower = await normalizeRow(row, context());
    const upper = await normalizeRow({ ...row, id: row.id.toUpperCase() }, context());

    expect(lower.nativeId).toBe(lower.nativeId.toLowerCase());
    expect(upper.id).toBe(lower.id);
    expect(upper.nativeId).toBe(lower.nativeId);
  });

  it('places the row in its subscription, region and zone', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());
    expect(vm.scope).toEqual({ provider: 'azure', account: SUB_A, region: 'westeurope', zone: '1' });
  });

  it('carries the tags ARG returned', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());
    expect(vm.tags).toEqual({ env: 'prod', team: 'shop' });
  });

  it('reads the lifecycle state out of the provisioning state', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());
    expect(vm.state).toBe('running');
    expect(vm.stateRaw).toBe('Succeeded');
  });

  it('reads a state that Azure spells in `state` rather than `provisioningState`', async () => {
    const db = await normalizeRow(find(RESOURCES_PAGE_2, 'shop-db'), context());
    expect(db.stateRaw).toBe('Ready');
    expect(db.state).toBe('available');
  });

  it('classifies a resource with a public IP as publicly exposed', async () => {
    const ip = await normalizeRow(find(RESOURCES_PAGE_1, 'web-01-ip'), context());
    expect(ip.exposure).toBe('public');
    expect(ip.network?.publicIps).toEqual(['20.31.44.5']);
    expect(ip.akas).toContain('20.31.44.5');
  });

  it('classifies a private-only resource as internal', async () => {
    const nic = await normalizeRow(find(RESOURCES_PAGE_1, 'web-01-nic'), context());
    expect(nic.exposure).toBe('internal');
    expect(nic.network?.privateIps).toEqual(['10.0.1.4']);
  });

  it('carries a DNS name as a cross-system alias', async () => {
    const db = await normalizeRow(find(RESOURCES_PAGE_2, 'shop-db'), context());
    expect(db.akas).toContain('shop-db.postgres.database.azure.com');
    expect(db.network?.dnsNames).toContain('shop-db.postgres.database.azure.com');
  });

  it('carries the id a virtual machine reports of itself, in lower case, so its telemetry links to it', async () => {
    const row = find(RESOURCES_PAGE_2, 'web-01');
    const vm = await normalizeRow({ ...row, properties: { ...row.properties, vmId: '02AAB8A4-74EF-476E-8182-F6D2BA4166A6' } }, context());

    expect(vm.akas).toContain('02aab8a4-74ef-476e-8182-f6d2ba4166a6');
    // What a collector on the machine sends: the `host.id` its metadata service gives it.
    const host = { type: 'host' as const, identifying: { 'host.id': '02aab8a4-74ef-476e-8182-f6d2ba4166a6' } };
    expect(linkEntity(host, buildResourceIndex([vm]))).toEqual([{ resourceId: vm.id, confidence: 'authoritative', rule: 'host.id' }]);
  });

  it('gives a row whose properties state no such id no alias', async () => {
    const row = find(RESOURCES_PAGE_2, 'web-01');
    const vm = await normalizeRow({ ...row, properties: { provisioningState: 'Succeeded' } }, context());

    expect(vm.akas).toEqual([]);
  });

  it('reads the disk size as a size fact', async () => {
    const disk = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01-os'), context());
    expect(disk.size?.storageGb).toBe(128);
  });

  it('hints the parent from the ARM id path: a subnet under its virtual network', async () => {
    const subnet = await normalizeRow(find(RESOURCES_PAGE_1, 'app'), context());
    const vnet = await normalizeRow(find(RESOURCES_PAGE_1, 'vnet-a'), context());
    expect(subnet.parentId).toBe(vnet.id);
  });

  it('hints a top-level resource at its resource group', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());
    const group = await normalizeRow(find(CONTAINERS_PAGE, 'shop-eu'), context());
    expect(vm.parentId).toBe(group.id);
  });

  it('hints a resource group at its subscription, and leaves the subscription rootless', async () => {
    const group = await normalizeRow(find(CONTAINERS_PAGE, 'shop-eu'), context());
    const subscription = await normalizeRow(find(CONTAINERS_PAGE, 'shop-production'), context());
    expect(group.parentId).toBe(subscription.id);
    expect(subscription.parentId).toBeNull();
    expect(subscription.kind).toBe('account');
    expect(group.kind).toBe('resource_group');
  });

  it('builds a urn that carries the provider, subscription, region and type', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());
    expect(vm.urn).toBe(`cm:azure:${SUB_A}:westeurope:microsoft.compute/virtualmachines:shop-eu/web-01`);
  });

  it('never carries a raw payload larger than the engine allows, and hashes what it keeps', async () => {
    const vm = await normalizeRow(find(RESOURCES_PAGE_2, 'web-01'), context());
    expect(vm.rawHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(vm.raw).length).toBeLessThan(32 * 1024);
  });
});
