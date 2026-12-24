// SPDX-License-Identifier: MIT

/**
 * A {@link PriceHttpClient} over recorded replies, used by the loader tests.
 *
 * It records every URL asked for, which is how the AWS test proves the negative that
 * matters most — that the 9 GB full offer file is never requested — and it hands the
 * body back in deliberately small chunks so a streaming parser is exercised across
 * chunk boundaries rather than handed one convenient string.
 */
import type { PriceHttpClient, PriceHttpRequest, PriceHttpResponse } from '../http.js';

/** One recorded reply. `body` is the raw text; `json` overrides it for JSON reads. */
export interface StubReply {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly json?: unknown;
}

/** One observed request. */
export interface StubCall {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** The stub and the log of what it was asked for. */
export interface StubClient {
  readonly client: PriceHttpClient;
  /** Every request in order, as a copy — a caller cannot mutate the log. */
  readonly calls: () => readonly StubCall[];
  readonly urls: () => readonly string[];
  /** How many times `url` was requested; 0 proves a file was never touched. */
  readonly countOf: (url: string) => number;
}

/** Bytes of `text`, in `size`-byte pieces, so chunk boundaries fall mid-record. */
const chunks = async function* (text: string, size: number): AsyncGenerator<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  for (let offset = 0; offset < bytes.length; offset += size) {
    yield await Promise.resolve(bytes.subarray(offset, Math.min(offset + size, bytes.length)));
  }
};

/**
 * @param reply - answers a URL. `attempt` counts previous requests for that same URL,
 *   from 0, so a route can answer 429 first and 200 second.
 * @param chunkSize - bytes per streamed piece. Small on purpose.
 */
export const stubClient = (reply: (url: string, attempt: number) => StubReply, chunkSize = 17): StubClient => {
  const calls: StubCall[] = [];

  const client: PriceHttpClient = {
    get: async (url: string, request?: PriceHttpRequest): Promise<PriceHttpResponse> => {
      const attempt = calls.filter((call) => call.url === url).length;
      calls.push({ url, headers: request?.headers ?? {} });
      const recorded = reply(url, attempt);
      const body = recorded.body ?? (recorded.json === undefined ? '' : JSON.stringify(recorded.json));
      return await Promise.resolve({
        status: recorded.status ?? 200,
        headers: recorded.headers ?? {},
        json: async () => await Promise.resolve(recorded.json ?? JSON.parse(body)),
        stream: () => chunks(body, chunkSize),
      });
    },
  };

  return {
    client,
    calls: () => [...calls],
    urls: () => calls.map((call) => call.url),
    countOf: (url: string) => calls.filter((call) => call.url === url).length,
  };
};
