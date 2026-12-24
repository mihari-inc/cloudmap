// SPDX-License-Identifier: MIT

/**
 * The adapter that binds the ARG port to the credentials already on the machine.
 *
 * `createArgTransport` takes a credential, which is right for a library: a
 * caller that already holds a `TokenCredential` passes it. Nothing on the CLI
 * side holds one, and nothing should — so this is where "whatever this process
 * is already authenticated as" becomes an {@link ArgTransport}, and it is the
 * export the CLI looks up (`PROVIDER_ADAPTERS.azure`) to reach a live estate.
 * Without it the package's discovery entry points have no production caller.
 *
 * `@azure/identity` stays an **optional peer**, resolved at run time through a
 * specifier typed as `string` so neither TypeScript nor a bundler tries to
 * resolve it at build time: this package type-checks, tests and ships without
 * it, exactly as the Google provider does with its SDK. On Container Apps the
 * `DefaultAzureCredential` chain picks up the user-assigned managed identity
 * named by `$AZURE_CLIENT_ID`, which is what the deploy module sets. No key, no
 * secret and no connection string is ever read by this package.
 */
import { CloudmapError } from '@mihari/cloudmap';

import { createArgTransport } from './transport.js';
import type { FetchLike } from './transport.js';
import type { ArgTransport, AzureCredential } from './types.js';

/** Raised when the optional identity SDK is not installed. */
export const E_AZURE_IDENTITY = 'E_AZURE_IDENTITY_MISSING';

/**
 * Module specifier of the optional SDK.
 *
 * Typed as `string`, not as the literal, so the import is resolved at run time
 * only — the package has no dependency on it.
 */
export const IDENTITY_SDK: string = '@azure/identity';

/** How the optional SDK is loaded; injected by the tests, which never import it. */
export type SdkLoader = (specifier: string) => Promise<unknown>;

/** Options of {@link createAzureTransport}. */
export interface AzureTransportOptions {
  /** Injected `fetch`, for tests. */
  readonly fetch?: FetchLike;
  /** Loader used instead of `import()`. */
  readonly load?: SdkLoader;
}

/** The one shape this adapter needs from `@azure/identity`. */
interface IdentitySdk {
  readonly DefaultAzureCredential: new () => AzureCredential;
}

/**
 * Builds the ARG transport from the ambient Azure credential.
 *
 * @param options - injected `fetch` and/or loader; never a credential.
 * @returns a transport that authenticates as this process already does.
 * @throws CloudmapError `E_AZURE_IDENTITY_MISSING` when the optional SDK is absent.
 */
export const createAzureTransport = async (options: AzureTransportOptions = {}): Promise<ArgTransport> => {
  const load: SdkLoader = options.load ?? (async (specifier: string) => await import(/* @vite-ignore */ specifier));
  let credential: AzureCredential;
  try {
    const sdk = (await load(IDENTITY_SDK)) as IdentitySdk;
    credential = new sdk.DefaultAzureCredential();
  } catch (cause) {
    throw new CloudmapError(
      E_AZURE_IDENTITY,
      `${E_AZURE_IDENTITY}: install ${IDENTITY_SDK} to run a live Azure discovery — it is the only supported way to authenticate, and this package never reads a key of its own`,
      { cause },
    );
  }
  return createArgTransport(credential, options.fetch === undefined ? {} : { fetch: options.fetch });
};
