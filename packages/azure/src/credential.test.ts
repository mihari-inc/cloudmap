// SPDX-License-Identifier: MIT
import { CloudmapError } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { ARG_ENDPOINT } from './transport.js';
import { E_AZURE_IDENTITY, IDENTITY_SDK, createAzureTransport } from './credential.js';

/** A stub standing in for `fetch`; this package never opens a socket in a test. */
const stubFetch = (): { readonly calls: { url: string; init: RequestInit }[]; readonly fetchLike: (url: string, init: RequestInit) => Promise<Response> } => {
  const calls: { url: string; init: RequestInit }[] = [];
  return {
    calls,
    fetchLike: async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      return await Promise.resolve(new Response(JSON.stringify({ data: [], count: 0, totalRecords: 0 }), { status: 200 }));
    },
  };
};

/** `@azure/identity` as the adapter uses it: one constructor, one `getToken`. */
const fakeSdk = { DefaultAzureCredential: class { getToken = async (): Promise<{ token: string; expiresOnTimestamp: number }> => await Promise.resolve({ token: 'ambient-token', expiresOnTimestamp: Date.now() + 600_000 }) } };

describe('createAzureTransport', () => {
  it('builds a transport on the ambient credential, so the CLI never handles one', async () => {
    const { calls, fetchLike } = stubFetch();
    const loaded: string[] = [];
    const transport = await createAzureTransport({
      fetch: fetchLike,
      load: async (specifier: string) => {
        loaded.push(specifier);
        return await Promise.resolve(fakeSdk);
      },
    });
    await transport({ query: 'Resources', subscriptions: ['sub-a'], top: 1000 });

    expect(loaded).toEqual([IDENTITY_SDK]);
    expect(calls[0]?.url).toBe(ARG_ENDPOINT);
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer ambient-token');
  });

  it('accepts the options object the CLI adapter contract passes, and needs nothing in it', async () => {
    // The CLI calls every provider adapter as `factory(options)`; a transport
    // built with no option at all must still be an ARG transport.
    const transport = await createAzureTransport({ load: async () => await Promise.resolve(fakeSdk) });
    expect(typeof transport).toBe('function');
  });

  it('names the package to install when the optional identity SDK is absent', async () => {
    const error = await createAzureTransport({
      load: () => Promise.reject(Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' })),
    }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(CloudmapError);
    expect((error as CloudmapError).code).toBe(E_AZURE_IDENTITY);
    expect((error as CloudmapError).message).toContain(IDENTITY_SDK);
  });
});
