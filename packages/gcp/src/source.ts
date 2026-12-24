// SPDX-License-Identifier: MIT

/**
 * The only file in this package that knows the Google SDK exists.
 *
 * `@google-cloud/asset` is an **optional** dependency, loaded by a dynamic
 * `import()` inside a try/catch, so a consumer who never runs a live discovery
 * — the engine, the renderer, every test in this repository — installs nothing
 * and crashes on nothing. The specifier is held in a variable so a bundler does
 * not try to resolve a package that may not be there, the same reason the engine
 * marks its own optional imports with `/* @vite-ignore *\/`.
 *
 * Credentials are never read by this package. The client is constructed with
 * Application Default Credentials, which the runtime resolves: on Cloud Run,
 * the job's attached service account. No key file is read, no key file path is
 * accepted, and no credential ever reaches a snapshot.
 */
import { CloudmapError } from '@mihari/cloudmap';

import { LIST_CONTENT_TYPE, SEARCH_PAGE_SIZE, SEARCH_READ_MASK } from './cai-types.js';
import type { Asset, ResourceSearchResult } from './cai-types.js';
import type { CaiSource, ListRequest, SearchRequest } from './discovery.js';

/** Raised when the optional Google SDK is not installed. */
export const E_SDK_MISSING = 'E_GCP_SDK_MISSING';

/**
 * Module specifier of the optional SDK.
 *
 * Typed as `string`, not as the literal, so neither TypeScript nor a bundler
 * resolves it at build time: this package type-checks and ships without
 * `@google-cloud/asset` present.
 */
const ASSET_SDK: string = '@google-cloud/asset';

/** The two paged calls this package makes, as the SDK exposes them. */
interface AssetClientLike {
  searchAllResourcesAsync(request: unknown): AsyncIterable<ResourceSearchResult>;
  listAssetsAsync(request: unknown): AsyncIterable<Asset>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The members of a protobuf `Value`, one of which is set. */
const VALUE_KINDS: readonly string[] = Object.freeze(['nullValue', 'numberValue', 'stringValue', 'boolValue', 'structValue', 'listValue']);

/** The member a `Value` has set: the SDK names it in `kind`; a plain copy just holds it. */
const kindOf = (value: Record<string, unknown>): string | undefined =>
  typeof value['kind'] === 'string' ? value['kind'] : VALUE_KINDS.find((kind) => Object.hasOwn(value, kind) && value[kind] !== null && value[kind] !== undefined);

const isValue = (value: unknown): value is Record<string, unknown> => isRecord(value) && kindOf(value) !== undefined;

/** `true` for a protobuf `Struct` as the SDK decodes one: nothing but `fields`, each of them a `Value`. */
const isStruct = (value: unknown): value is { readonly fields: Record<string, Record<string, unknown>> } =>
  isRecord(value) && Object.keys(value).length === 1 && isRecord(value['fields']) && Object.values(value['fields']).every(isValue);

const plainValue = (value: Record<string, unknown>): unknown => {
  const kind = kindOf(value);
  const held = kind === undefined ? undefined : value[kind];
  if (kind === 'structValue') return isStruct(held) ? plainStruct(held) : {};
  if (kind === 'listValue') return (isRecord(held) && Array.isArray(held['values']) ? held['values'] : []).map((item) => (isValue(item) ? plainValue(item) : null));
  return kind === 'nullValue' ? null : held;
};

const plainStruct = (struct: { readonly fields: Record<string, Record<string, unknown>> }): Record<string, unknown> =>
  Object.fromEntries(Object.entries(struct.fields).map(([key, value]) => [key, plainValue(value)]));

/**
 * A `listAssets` row with its body as a plain object.
 *
 * Over gRPC the SDK hands `resource.data` over as a protobuf `Struct`
 * (`{ fields: { name: { stringValue: … } } }`), and nothing downstream knows
 * that shape: read as it comes, the name, the state, the labels, the creation
 * time and the id of an instance are all absent. A body that is already plain
 * (another transport, a recorded page) is left as it is.
 */
const withPlainBody = (row: Asset): Asset => {
  const data: unknown = row.resource?.data;
  return isStruct(data) ? { ...row, resource: { ...row.resource, data: plainStruct(data) } } : row;
};

/**
 * The {@link CaiSource} over an SDK client: the two requests as this package
 * sends them, and the rows as the rest of the package reads them.
 */
export const caiSourceOf = (client: AssetClientLike): CaiSource => ({
  searchAllResources: (request: SearchRequest): AsyncIterable<ResourceSearchResult> =>
    client.searchAllResourcesAsync({
      scope: request.scope,
      ...(request.query === undefined ? {} : { query: request.query }),
      ...(request.assetTypes === undefined ? {} : { assetTypes: [...request.assetTypes] }),
      pageSize: request.pageSize,
      readMask: { paths: [...request.readMask.paths] },
    }),
  async *listAssets(request: ListRequest): AsyncIterable<Asset> {
    const rows = client.listAssetsAsync({
      parent: request.parent,
      contentType: request.contentType,
      ...(request.assetTypes === undefined ? {} : { assetTypes: [...request.assetTypes] }),
      pageSize: request.pageSize,
    });
    for await (const row of rows) yield withPlainBody(row);
  },
});

/** Options of {@link createCaiSource}. */
export interface CaiSourceOptions {
  /**
   * Passed to the SDK client constructor (`apiEndpoint`, `retryOptions`, …).
   * Never a credential: Application Default Credentials are the only
   * authentication path this package supports.
   */
  readonly clientOptions?: Readonly<Record<string, unknown>>;
}

/**
 * Builds the live CAI source.
 *
 * @param options - client options; never credentials.
 * @returns a {@link CaiSource} backed by `AssetServiceClient`.
 * @throws CloudmapError `E_GCP_SDK_MISSING` when the optional SDK is absent.
 */
export const createCaiSource = async (options: CaiSourceOptions = {}): Promise<CaiSource> => {
  let client: AssetClientLike;
  try {
    const sdk = (await import(/* @vite-ignore */ ASSET_SDK)) as {
      readonly AssetServiceClient: new (clientOptions?: Readonly<Record<string, unknown>>) => AssetClientLike;
    };
    client = new sdk.AssetServiceClient(options.clientOptions);
  } catch (cause) {
    throw new CloudmapError(
      E_SDK_MISSING,
      `${E_SDK_MISSING}: install ${ASSET_SDK} to run a live Google Cloud discovery`,
      { cause },
    );
  }
  return caiSourceOf(client);
};

/** The request a live search sends, exposed so an operator can diff it against the read mask they reviewed. */
export const liveSearchRequest = (scope: string): SearchRequest =>
  Object.freeze({ scope, pageSize: SEARCH_PAGE_SIZE, readMask: { paths: SEARCH_READ_MASK } });

/** The request a live list sends. */
export const liveListRequest = (parent: string): ListRequest =>
  Object.freeze({ parent, contentType: LIST_CONTENT_TYPE, pageSize: SEARCH_PAGE_SIZE });
