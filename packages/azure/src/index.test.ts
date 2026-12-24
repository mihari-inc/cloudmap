// SPDX-License-Identifier: MIT
import { buildResourceIndex, linkEntity } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { ALL_RESOURCES, CONTAINERS_PAGE, SUB_A } from './__fixtures__/arg.js';
import * as azure from './index.js';
import type { ArgRequest, ArgResponse } from './types.js';

/** Replays the recorded pages: containers first, then the resources in two pages. */
const recordedTransport = () => {
  const queries: string[] = [];
  const page = (rows: readonly unknown[], skipToken?: string, total = rows.length): ArgResponse => ({
    status: 200,
    headers: new Headers({ 'x-ms-user-quota-remaining': '14', 'x-ms-user-quota-resets-after': '00:00:05' }),
    body: { data: rows, count: rows.length, totalRecords: total, ...(skipToken === undefined ? {} : { $skipToken: skipToken }) },
  });
  return async (request: ArgRequest): Promise<ArgResponse> => {
    queries.push(request.query);
    if (request.query.startsWith('ResourceContainers')) return await Promise.resolve(page(CONTAINERS_PAGE));
    if (request.skipToken === undefined) return await Promise.resolve(page(ALL_RESOURCES.slice(0, 3), 'cursor-1', ALL_RESOURCES.length));
    return await Promise.resolve(page(ALL_RESOURCES.slice(3), undefined, ALL_RESOURCES.length));
  };
};

describe('the package surface', () => {
  it('describes itself as the available Azure provider', () => {
    expect(azure.provider).toEqual({ id: 'azure', status: 'available' });
    expect(azure.PROVIDER_ID).toBe('azure');
  });

  it('exports the adapter the CLI loads to reach a live estate', () => {
    // `PROVIDER_ADAPTERS.azure` in the CLI names this export; dropping it here
    // would leave `cloudmap discover azure` with nothing to call.
    expect(typeof azure.createAzureTransport).toBe('function');
  });

  it('exports the paging limits the ARG contract imposes', () => {
    expect(azure.PAGE_TOP).toBe(1000);
    expect(azure.SUBSCRIPTION_BATCH).toBe(300);
  });
});

describe('discover', () => {
  it('reads both tables and returns a snapshot of the estate', async () => {
    const snapshot = await azure.discover(recordedTransport(), [SUB_A], { observedAt: '2026-09-15T10:00:00.000Z' });

    expect(snapshot.schema).toBe('cloudmap.snapshot/v1');
    expect(snapshot.resources).toHaveLength(CONTAINERS_PAGE.length + ALL_RESOURCES.length);
    expect(snapshot.scopes[0]?.externalId).toBe(SUB_A);
  });

  it('links the telemetry of a virtual machine to it, by the id the recorded row states', async () => {
    const recorded = ALL_RESOURCES.find((row) => row.name === 'web-01')?.properties?.['vmId'];
    const snapshot = await azure.discover(recordedTransport(), [SUB_A]);
    const vm = snapshot.resources.find((resource) => resource.name === 'web-01');

    expect(typeof recorded).toBe('string');
    const host = { type: 'host' as const, identifying: { 'host.id': String(recorded) } };
    expect(linkEntity(host, buildResourceIndex(snapshot.resources))).toEqual([{ resourceId: vm?.id, confidence: 'authoritative', rule: 'host.id' }]);
  });

  it('pages the Resources table through to the end', async () => {
    const rows = await azure.discoverRows(recordedTransport(), [SUB_A]);
    expect(rows.resources).toHaveLength(ALL_RESOURCES.length);
    expect(rows.containers).toHaveLength(CONTAINERS_PAGE.length);
  });

  it('refuses to run with no subscription', async () => {
    await expect(azure.discover(recordedTransport(), [])).rejects.toMatchObject({ code: azure.E_ARG_QUERY });
  });
});
