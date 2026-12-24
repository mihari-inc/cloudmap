// SPDX-License-Identifier: MIT

/**
 * The one HTTP port the two price loaders speak, and the only thing they know about
 * the network.
 *
 * The loaders do NOT open a connection themselves, and this file deliberately holds
 * no default implementation. `src/pricing/no-network.test.ts` asserts that no shipped
 * source under `./pricing` calls the platform request primitive outside the CLI-only
 * client path, which is not a formality: a loader that could reach a vendor on import
 * would turn `cloudmap price sync` from an explicit operator action into something a
 * map render might trip over. The host — the CLI, or Mihari's worker — supplies the
 * adapter over this interface, and the tests supply a stub over recorded fixtures.
 *
 * `stream()` exists because of one number: the AWS `AmazonEC2` full offer file is
 * 9,071,234,824 bytes. A port whose only body accessor was `text()` would invite a
 * caller to buffer that, so the byte stream is the primary accessor and `json()` is
 * offered only for the small index documents.
 */

/** A response, with the body exposed as bytes so a large one is never buffered. */
export interface PriceHttpResponse {
  readonly status: number;
  /** Header names lower-cased, so a caller never guesses at `ETag` vs `etag`. */
  readonly headers: Readonly<Record<string, string>>;
  /** For small documents only — index files, JSON pages. */
  readonly json: () => Promise<unknown>;
  /** The body in arrival order. The only safe accessor for a multi-gigabyte file. */
  readonly stream: () => AsyncIterable<Uint8Array>;
}

/** Request options. Only conditional-request and accept headers are ever needed. */
export interface PriceHttpRequest {
  readonly headers?: Readonly<Record<string, string>>;
}

/** The host-supplied transport. GET is the only verb a public catalogue needs. */
export interface PriceHttpClient {
  readonly get: (url: string, request?: PriceHttpRequest) => Promise<PriceHttpResponse>;
}

/** Injected so a backoff can be proved in a test without spending the wall clock. */
export type Sleep = (milliseconds: number) => Promise<void>;

/** Reads a header case-insensitively; `undefined` when absent or empty. */
export const headerOf = (response: PriceHttpResponse, name: string): string | undefined => {
  const value = response.headers[name.toLowerCase()];
  return value === undefined || value === '' ? undefined : value;
};

/** HTTP 304: the conditional request matched, so the body was not sent again. */
export const NOT_MODIFIED = 304;
