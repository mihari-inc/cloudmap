// SPDX-License-Identifier: MIT

/**
 * One SDK client per `(package, region)`, and the response shape the port promises.
 *
 * A scan touches twenty-nine APIs across up to thirty regions, so clients are
 * pooled: building one per call would rebuild a credential resolver, an endpoint
 * resolver and an HTTP agent thousands of times, and would defeat the SDK's own
 * connection reuse.
 *
 * Every client is built with `maxAttempts: 1`. The SDK's `standard` retry mode
 * would otherwise stack three attempts underneath the five of
 * `runtime/backoff.ts`, turning one throttled listing into fifteen requests
 * against the region's budget; 05-TECH-DOC.md §11.1 puts the retry policy in one
 * place, and that place is `backoff.ts`.
 */
import type { AwsResponse } from '../api/operations.js';
import { isObject } from '../read.js';
import { sdkClientClass, sdkCommandClass } from './sdk.js';
import type { SdkClient } from './sdk.js';
import type { CredentialProvider } from './credentials.js';

/** S3 is the one client that addresses buckets outside its own region. */
const S3_CLIENT = '@aws-sdk/client-s3';

/** The SDK's own retry loop is disabled; `runtime/backoff.ts` owns retries. */
const CLIENT_MAX_ATTEMPTS = 1;

/** A pool of SDK clients, all sharing one credential provider. */
export interface ClientPool {
  /** The client for one package in one real region; built once, then reused. */
  clientFor(packageName: string, region: string): Promise<SdkClient>;
  /** How many clients are currently open. */
  size(): number;
  /** Destroys every client and empties the pool. */
  close(): void;
}

const keyOf = (packageName: string, region: string): string => `${packageName}|${region}`;

/**
 * Creates a client pool.
 *
 * @param credentials - the provider every client is built with; never a value.
 * @returns the pool.
 */
export const createClientPool = (credentials: CredentialProvider): ClientPool => {
  const clients = new Map<string, Promise<SdkClient>>();

  const build = async (packageName: string, region: string): Promise<SdkClient> => {
    const ClientClass = await sdkClientClass(packageName);
    return new ClientClass({
      region,
      credentials,
      maxAttempts: CLIENT_MAX_ATTEMPTS,
      // A bucket in another region answers `GetBucketLocation`/`GetBucketTagging`
      // with a redirect; following it costs one extra round trip and saves a
      // spurious `denied`-looking coverage row for every out-of-region bucket.
      ...(packageName === S3_CLIENT ? { followRegionRedirects: true } : {}),
    });
  };

  return Object.freeze({
    clientFor: async (packageName: string, region: string): Promise<SdkClient> => {
      const key = keyOf(packageName, region);
      const cached = clients.get(key);
      if (cached !== undefined) return await cached;
      const pending = build(packageName, region);
      clients.set(key, pending);
      return await pending;
    },
    size: (): number => clients.size,
    close: (): void => {
      const pending = [...clients.values()];
      clients.clear();
      for (const client of pending) {
        void client.then((instance) => {
          instance.destroy();
        }).catch(() => undefined);
      }
    },
  });
};

/**
 * The response body, without the SDK's transport metadata.
 *
 * `$metadata` (request id, attempt count, HTTP status) describes the call, not
 * the resource, and every normaliser reads named members through `src/read.ts`;
 * dropping it keeps a recorded fixture and a live response the same document.
 *
 * @param response - whatever the client returned.
 * @returns a frozen object; `{}` when the client answered with a non-object.
 */
export const responseBody = (response: unknown): AwsResponse => {
  if (!isObject(response)) return Object.freeze({});
  const entries = Object.entries(response).filter(([key]) => key !== '$metadata');
  return Object.freeze(Object.fromEntries(entries));
};

/**
 * Issues one command on a pooled client.
 *
 * @param pool - the client pool.
 * @param packageName - the SDK package the command lives in.
 * @param command - the command class name, e.g. `DescribeVpcsCommand`.
 * @param region - a real AWS region.
 * @param input - the request members, passed verbatim.
 * @returns the response body.
 * @throws whatever the SDK threw, with its `name` and `$metadata` intact so
 *   `runtime/coverage.ts` can classify it.
 */
export const issueCommand = async (
  pool: ClientPool,
  packageName: string,
  command: string,
  region: string,
  input: Readonly<Record<string, unknown>>,
): Promise<AwsResponse> => {
  const client = await pool.clientFor(packageName, region);
  const CommandClass = await sdkCommandClass(packageName, command);
  return responseBody(await client.send(new CommandClass(input)));
};
