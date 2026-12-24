// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { ARG_ENDPOINT, ARG_SCOPE, E_AZURE_CREDENTIAL, createArgTransport } from './transport.js';
import type { AzureCredential } from './types.js';

const credential: AzureCredential = {
  getToken: async () => await Promise.resolve({ token: 'recorded-token', expiresOnTimestamp: Date.now() + 600_000 }),
};

/** A stub standing in for `fetch`; this package never opens a socket in a test. */
const stubFetch = () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchLike = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    return await Promise.resolve(
      new Response(JSON.stringify({ data: [], count: 0, totalRecords: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-ms-user-quota-remaining': '14', 'x-ms-user-quota-resets-after': '00:00:05' },
      }),
    );
  };
  return { calls, fetchLike };
};

describe('createArgTransport', () => {
  it('posts the query to the ARG endpoint with the bearer token and the paging options', async () => {
    const { calls, fetchLike } = stubFetch();
    const transport = createArgTransport(credential, { fetch: fetchLike });
    await transport({ query: 'Resources', subscriptions: ['sub-a'], top: 1000, skipToken: 'cursor-1' });

    const call = calls[0];
    expect(call?.url).toBe(ARG_ENDPOINT);
    expect(call?.init.method).toBe('POST');
    expect(new Headers(call?.init.headers).get('authorization')).toBe('Bearer recorded-token');
    expect(JSON.parse(String(call?.init.body))).toEqual({
      query: 'Resources',
      subscriptions: ['sub-a'],
      options: { $top: 1000, resultFormat: 'objectArray', $skipToken: 'cursor-1' },
    });
  });

  it('keeps the response headers, because the throttling budget lives in them', async () => {
    const { fetchLike } = stubFetch();
    const transport = createArgTransport(credential, { fetch: fetchLike });
    const response = await transport({ query: 'Resources', subscriptions: ['sub-a'], top: 1000 });

    expect(response.status).toBe(200);
    expect(response.headers.get('x-ms-user-quota-remaining')).toBe('14');
  });

  it('asks for a token scoped to ARM only', async () => {
    const scopes: string[] = [];
    const recording: AzureCredential = {
      getToken: async (scope) => {
        scopes.push(String(scope));
        return await Promise.resolve({ token: 't', expiresOnTimestamp: Date.now() + 1_000 });
      },
    };
    const { fetchLike } = stubFetch();
    await createArgTransport(recording, { fetch: fetchLike })({ query: 'Resources', subscriptions: ['sub-a'], top: 1000 });
    expect(scopes).toEqual([ARG_SCOPE]);
  });

  it('fails clearly when the credential yields no token', async () => {
    const empty: AzureCredential = { getToken: async () => await Promise.resolve(null) };
    const { fetchLike } = stubFetch();
    await expect(createArgTransport(empty, { fetch: fetchLike })({ query: 'Resources', subscriptions: ['sub-a'], top: 1000 })).rejects.toMatchObject({
      code: E_AZURE_CREDENTIAL,
    });
  });
});
