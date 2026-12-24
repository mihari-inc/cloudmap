// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { ALL_RESOURCES, RESOURCES_PAGE_1, RESOURCES_PAGE_2, SUB_A, SUB_B } from './__fixtures__/arg.js';
import { E_ARG_QUERY, E_ARG_TRUNCATED, MAX_THROTTLE_RETRIES, PAGE_TOP, SUBSCRIPTION_BATCH, queryAll } from './arg-client.js';
import type { ArgRequest, ArgResponse } from './types.js';

/** Builds a recorded response with the quota headers ARG stamps on every reply. */
const reply = (
  rows: readonly unknown[],
  extra: { readonly skipToken?: string; readonly totalRecords?: number; readonly status?: number; readonly remaining?: string; readonly resets?: string } = {},
): ArgResponse => ({
  status: extra.status ?? 200,
  headers: new Headers({
    'x-ms-user-quota-remaining': extra.remaining ?? '14',
    'x-ms-user-quota-resets-after': extra.resets ?? '00:00:05',
  }),
  body: {
    data: rows,
    count: rows.length,
    totalRecords: extra.totalRecords ?? rows.length,
    ...(extra.skipToken === undefined ? {} : { $skipToken: extra.skipToken }),
  },
});

/** A transport that replays a script and records what it was asked. */
const scripted = (script: readonly ArgResponse[]) => {
  const seen: ArgRequest[] = [];
  let index = 0;
  const transport = async (request: ArgRequest): Promise<ArgResponse> => {
    seen.push(request);
    const response = script[Math.min(index, script.length - 1)];
    index += 1;
    return await Promise.resolve(response as ArgResponse);
  };
  return { transport, seen };
};

/** Records the waits the client asked for instead of performing them. */
const recorder = () => {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => { waits.push(ms); await Promise.resolve(); } };
};

describe('queryAll paging', () => {
  it('asks for the ARG maximum page size', () => {
    expect(PAGE_TOP).toBe(1000);
  });

  it('follows $skipToken until the last page and concatenates the rows', async () => {
    const { transport, seen } = scripted([
      reply(RESOURCES_PAGE_1, { skipToken: 'cursor-1', totalRecords: ALL_RESOURCES.length }),
      reply(RESOURCES_PAGE_2, { totalRecords: ALL_RESOURCES.length }),
    ]);
    const rows = await queryAll(transport, 'Resources', [SUB_A], { sleep: recorder().sleep });

    expect(rows).toHaveLength(ALL_RESOURCES.length);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.skipToken).toBeUndefined();
    expect(seen[0]?.top).toBe(PAGE_TOP);
    expect(seen[1]?.skipToken).toBe('cursor-1');
  });

  it('stops at the first page when no cursor comes back', async () => {
    const { transport, seen } = scripted([reply(ALL_RESOURCES)]);
    await queryAll(transport, 'Resources', [SUB_A], { sleep: recorder().sleep });
    expect(seen).toHaveLength(1);
  });
});

describe('queryAll subscription batching', () => {
  it('caps a query at 300 subscriptions', () => {
    expect(SUBSCRIPTION_BATCH).toBe(300);
  });

  it('splits a tenant larger than the cap into whole batches', async () => {
    const subscriptions = Array.from({ length: 701 }, (_, index) => `sub-${index}`);
    const { transport, seen } = scripted([reply([])]);
    await queryAll(transport, 'Resources', subscriptions, { sleep: recorder().sleep });

    expect(seen).toHaveLength(3);
    expect(seen.map((request) => request.subscriptions.length)).toEqual([300, 300, 101]);
    expect(seen.every((request) => request.subscriptions.length <= SUBSCRIPTION_BATCH)).toBe(true);
  });

  it('refuses a query with no subscription rather than asking ARG for the whole tenant', async () => {
    const { transport } = scripted([reply([])]);
    await expect(queryAll(transport, 'Resources', [], { sleep: recorder().sleep })).rejects.toMatchObject({ code: E_ARG_QUERY });
  });
});

describe('queryAll quota backoff', () => {
  it('waits the reset window when the budget is spent, although the status is 200', async () => {
    const clock = recorder();
    const { transport } = scripted([
      reply(RESOURCES_PAGE_1, { skipToken: 'cursor-1', totalRecords: ALL_RESOURCES.length, remaining: '0', resets: '00:00:05' }),
      reply(RESOURCES_PAGE_2, { totalRecords: ALL_RESOURCES.length }),
    ]);
    await queryAll(transport, 'Resources', [SUB_A], { sleep: clock.sleep });
    expect(clock.waits).toContain(5_000);
  });

  it('RETRIES a 200 that the quota truncated instead of accepting a short estate', async () => {
    // The trap: quota spent, HTTP 200, no $skipToken, but totalRecords says
    // there is more. A 429-only client returns here with half the estate.
    const clock = recorder();
    const { transport, seen } = scripted([
      reply(RESOURCES_PAGE_1, { totalRecords: ALL_RESOURCES.length, remaining: '0', resets: '00:00:05' }),
      reply(RESOURCES_PAGE_1, { skipToken: 'cursor-1', totalRecords: ALL_RESOURCES.length }),
      reply(RESOURCES_PAGE_2, { totalRecords: ALL_RESOURCES.length }),
    ]);
    const rows = await queryAll(transport, 'Resources', [SUB_A], { sleep: clock.sleep });

    expect(seen.length).toBeGreaterThan(2);
    expect(rows).toHaveLength(ALL_RESOURCES.length);
    expect(clock.waits).toContain(5_000);
  });

  it('retries a 429 and keeps its rows once the retry succeeds', async () => {
    const clock = recorder();
    const { transport, seen } = scripted([
      { status: 429, headers: new Headers({ 'retry-after': '3' }), body: { error: { code: 'TooManyRequests' } } },
      reply(ALL_RESOURCES),
    ]);
    const rows = await queryAll(transport, 'Resources', [SUB_A], { sleep: clock.sleep });

    expect(seen).toHaveLength(2);
    expect(rows).toHaveLength(ALL_RESOURCES.length);
    expect(clock.waits).toContain(3_000);
  });

  it('gives up loudly rather than returning a truncated estate', async () => {
    const clock = recorder();
    const { transport } = scripted([reply(RESOURCES_PAGE_1, { totalRecords: 99, remaining: '0', resets: '00:00:01' })]);
    await expect(queryAll(transport, 'Resources', [SUB_A], { sleep: clock.sleep })).rejects.toMatchObject({ code: E_ARG_TRUNCATED });
    expect(clock.waits.length).toBe(MAX_THROTTLE_RETRIES);
  });

  it('surfaces a non-throttling error instead of retrying it', async () => {
    const { transport } = scripted([{ status: 403, headers: new Headers(), body: { error: { code: 'AuthorizationFailed', message: 'no Reader' } } }]);
    await expect(queryAll(transport, 'Resources', [SUB_A], { sleep: recorder().sleep })).rejects.toMatchObject({ code: E_ARG_QUERY });
  });
});
