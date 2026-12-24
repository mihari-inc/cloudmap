// SPDX-License-Identifier: MIT

/**
 * The HTTP transport: one POST to the Azure Resource Graph REST endpoint.
 *
 * This is deliberately the whole Azure client. No SDK sits underneath it,
 * because `quota.ts` pages off **response headers** and every abstraction
 * between the client and the socket is an abstraction that can drop them; a
 * paging loop that cannot see `x-ms-user-quota-remaining` is the truncation bug
 * this package exists to avoid.
 *
 * Authentication stays where it belongs: the caller supplies an
 * {@link AzureCredential}, which `@azure/identity`'s `TokenCredential`
 * satisfies structurally, so a managed identity, a workload identity or a
 * service principal all work unchanged. The token is requested for the ARM
 * scope and nothing wider, and it is never logged, stored or returned.
 */
import { CloudmapError } from '@mihari/cloudmap';

import type { ArgRequest, ArgResponse, ArgTransport, AzureCredential } from './types.js';

/** The ARG query endpoint. */
export const ARG_ENDPOINT = 'https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01';

/** The only scope a token is ever requested for. */
export const ARG_SCOPE = 'https://management.azure.com/.default';

/** The credential produced no token. */
export const E_AZURE_CREDENTIAL = 'E_AZURE_CREDENTIAL';

/** `fetch`, narrowed to what this module uses, so a test can pass a stub. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Options of {@link createArgTransport}. */
export interface TransportOptions {
  /** Injected `fetch`; the global one by default. */
  readonly fetch?: FetchLike;
}

/**
 * Builds the transport the paging client calls.
 *
 * @param credential - anything with `@azure/identity`'s `getToken` shape.
 * @param options - injected `fetch`, for tests.
 * @returns a transport that POSTs one ARG query and returns status, headers and body.
 */
export const createArgTransport = (credential: AzureCredential, options: TransportOptions = {}): ArgTransport => {
  const call: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));

  return async (request: ArgRequest): Promise<ArgResponse> => {
    const access = await credential.getToken(ARG_SCOPE);
    if (access === null || access.token === '') {
      throw new CloudmapError(E_AZURE_CREDENTIAL, `${E_AZURE_CREDENTIAL}: the Azure credential returned no token for ${ARG_SCOPE}`);
    }
    const body = JSON.stringify({
      query: request.query,
      subscriptions: [...request.subscriptions],
      options: {
        $top: request.top,
        resultFormat: 'objectArray',
        ...(request.skipToken === undefined ? {} : { $skipToken: request.skipToken }),
      },
    });
    const response = await call(ARG_ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json', accept: 'application/json' },
      body,
    });
    // A body that is not JSON is not an error here: the status and the headers
    // are what the paging loop decides on, and it handles a missing body.
    const parsed = await response.json().catch(() => undefined);
    return { status: response.status, headers: response.headers, body: parsed };
  };
};
