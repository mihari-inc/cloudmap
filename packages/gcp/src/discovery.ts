// SPDX-License-Identifier: MIT

/**
 * Discovery through Cloud Asset Inventory.
 *
 * One API answers for a whole organization: `searchAllResources` streams every
 * asset the caller can see, and `listAssets(RESOURCE)` fills in the types the
 * search index does not carry. The search runs under the read mask of
 * `cai-types.ts`, which never asks for `versionedResources`. The list asks for
 * `RESOURCE` content, the representation of each resource, of which
 * {@link assetOfAsset} keeps five fields: the name, the state, the labels, the
 * creation time and, for a Compute Engine instance, its id. `RESOURCE_DATA` is
 * never requested, so no object, row or log line is ever read.
 *
 * Neither read is performed here. {@link CaiSource} is the port; the adapter in
 * `source.ts` is the only file in the package that knows the Google SDK exists,
 * exactly as `KubeSource` confines the Kubernetes client.
 *
 * A refused or throttled read degrades into a `Coverage` row. Partial results
 * are the normal outcome on a large estate and are never thrown.
 */
import type { Coverage } from '@mihari/cloudmap';

import { INSTANCE_TYPE, LIST_CONTENT_TYPE, SEARCH_PAGE_SIZE, SEARCH_READ_MASK } from './cai-types.js';
import type { Asset, GcpAsset, ResourceSearchResult } from './cai-types.js';

/** The `searchAllResources` request this package sends. */
export interface SearchRequest {
  /** `organizations/<id>`, `folders/<id>` or `projects/<id>`. */
  readonly scope: string;
  /** CAI query language; empty for "everything visible". */
  readonly query?: string;
  /** Asset types to restrict the search to; empty for all of them. */
  readonly assetTypes?: readonly string[];
  /** Always {@link SEARCH_PAGE_SIZE}. */
  readonly pageSize: number;
  /** The enumerated field mask; never `{ paths: ['*'] }`. */
  readonly readMask: { readonly paths: readonly string[] };
}

/** The `listAssets` request this package sends. */
export interface ListRequest {
  readonly parent: string;
  readonly contentType: typeof LIST_CONTENT_TYPE;
  readonly assetTypes?: readonly string[];
  readonly pageSize: number;
}

/**
 * The customer-side port onto Cloud Asset Inventory.
 *
 * Both methods are async iterables because both CAI calls are server-streamed
 * and paged: the adapter hands rows over as they arrive rather than buffering
 * an organization in memory.
 */
export interface CaiSource {
  searchAllResources(request: SearchRequest): AsyncIterable<ResourceSearchResult>;
  listAssets(request: ListRequest): AsyncIterable<Asset>;
}

/** Options of {@link discover}. */
export interface DiscoverOptions {
  /** CAI scope: `organizations/<id>`, `folders/<id>` or `projects/<id>`. */
  readonly scope: string;
  /** Restricts both reads to these asset types. */
  readonly assetTypes?: readonly string[];
  /** CAI query language expression passed to the search. */
  readonly query?: string;
  /** Asset types read through `listAssets` rather than the search index. */
  readonly listAssetTypes?: readonly string[];
}

/** What one discovery pass produced. */
export interface DiscoveryResult {
  /** One asset per full resource name, both reads merged. */
  readonly assets: readonly GcpAsset[];
  /** One row per service read, plus one per failure. */
  readonly coverage: readonly Coverage[];
}

const GOOGLEAPIS = '.googleapis.com';

/** Short service name of a CAI asset type: `compute.googleapis.com/Instance` → `compute`. */
export const serviceOf = (assetType: string): string => assetType.split(GOOGLEAPIS)[0] ?? '';

const defined = <T>(value: T | undefined): value is T => value !== undefined;

/** `searchAllResources` splits the ancestry; this puts it back together, innermost first. */
const ancestryOf = (row: ResourceSearchResult): readonly string[] =>
  [row.project, ...(row.folders ?? []), row.organization].filter(defined);

/**
 * Converts one search row into the package's single asset shape.
 *
 * @param row - a recorded or live `ResourceSearchResult`.
 * @returns the asset, with `ancestors[]` rebuilt from `project` / `folders` / `organization`.
 */
export const assetOfSearchResult = (row: ResourceSearchResult): GcpAsset =>
  Object.freeze({
    name: row.name,
    assetType: row.assetType,
    ancestors: Object.freeze(ancestryOf(row)),
    ...(row.displayName === undefined ? {} : { displayName: row.displayName }),
    ...(row.location === undefined ? {} : { location: row.location }),
    ...(row.labels === undefined ? {} : { labels: row.labels }),
    ...(row.networkTags === undefined ? {} : { networkTags: row.networkTags }),
    ...(row.state === undefined ? {} : { state: row.state }),
    ...(row.createTime === undefined ? {} : { createTime: row.createTime }),
    ...(row.updateTime === undefined ? {} : { updateTime: row.updateTime }),
    ...(row.parentFullResourceName === undefined ? {} : { parentFullResourceName: row.parentFullResourceName }),
    ...(row.additionalAttributes === undefined ? {} : { additionalAttributes: row.additionalAttributes }),
  });

const STATE_FIELDS: readonly string[] = Object.freeze(['status', 'state', 'lifecycleState']);

const stringField = (data: Readonly<Record<string, unknown>> | undefined, fields: readonly string[]): string | undefined => {
  for (const field of fields) {
    const value = data?.[field];
    if (typeof value === 'string') return value;
  }
  return undefined;
};

const labelsOf = (data: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, string>> | undefined => {
  const labels = data?.['labels'];
  if (labels === null || typeof labels !== 'object') return undefined;
  const entries = Object.entries(labels as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return entries.length === 0 ? undefined : Object.freeze(Object.fromEntries(entries));
};

/**
 * Converts one `listAssets` row into the package's single asset shape.
 *
 * @param asset - a recorded or live CAI `Asset`.
 * @returns the asset, taking the ancestry CAI computed verbatim.
 */
export const assetOfAsset = (asset: Asset): GcpAsset => {
  const data = asset.resource?.data;
  const created = stringField(data, ['createTime', 'creationTimestamp', 'timeCreated']);
  const state = stringField(data, STATE_FIELDS);
  const labels = labelsOf(data);
  const name = stringField(data, ['displayName', 'name']);
  // A string only: the Compute API writes this 64-bit id as one, and a number could not hold it.
  const instanceId = asset.assetType === INSTANCE_TYPE ? stringField(data, ['id']) : undefined;
  return Object.freeze({
    name: asset.name,
    assetType: asset.assetType,
    ancestors: Object.freeze([...(asset.ancestors ?? [])]),
    ...(name === undefined ? {} : { displayName: name }),
    ...(asset.resource?.location === undefined ? {} : { location: asset.resource.location }),
    ...(labels === undefined ? {} : { labels }),
    ...(state === undefined ? {} : { state }),
    ...(created === undefined ? {} : { createTime: created }),
    ...(asset.updateTime === undefined ? {} : { updateTime: asset.updateTime }),
    ...(instanceId === undefined ? {} : { instanceId }),
  });
};

/**
 * gRPC status codes mapped onto the coverage vocabulary.
 *
 * The vocabulary has no generic failure, so anything unrecognised is reported
 * as `denied`: a reviewer looking at a missing service should look at the
 * grants first, and a wrong guess of `timeout` would send them elsewhere.
 */
const STATUS_BY_CODE: Readonly<Record<number, Coverage['status']>> = Object.freeze({
  4: 'timeout',
  7: 'denied',
  8: 'throttled',
  12: 'unsupported',
  14: 'timeout',
  16: 'denied',
});

const statusOf = (error: unknown): Coverage['status'] => {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return typeof code === 'number' ? (STATUS_BY_CODE[code] ?? 'denied') : 'denied';
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Drains one async iterable, keeping whatever arrived before a failure. */
const drain = async <T, R>(
  rows: AsyncIterable<T>,
  convert: (row: T) => R,
  service: string,
): Promise<{ readonly rows: readonly R[]; readonly failure?: Coverage }> => {
  const out: R[] = [];
  try {
    for await (const row of rows) out.push(convert(row));
    return { rows: out };
  } catch (error) {
    // Partial pages are kept: half an estate is worth more than an exception.
    return {
      rows: out,
      failure: { provider: 'gcp', service, status: statusOf(error), rows: out.length, error: messageOf(error) },
    };
  }
};

/** Service name used when a whole read fails before any row names a service. */
export const CAI_SERVICE = 'cloudasset';

const okCoverage = (assets: readonly GcpAsset[], failed: ReadonlySet<string>): Coverage[] => {
  const counts = new Map<string, number>();
  for (const asset of assets) {
    const service = serviceOf(asset.assetType);
    counts.set(service, (counts.get(service) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([service]) => !failed.has(service))
    .map(([service, rows]) => ({ provider: 'gcp' as const, service, status: 'ok' as const, rows }));
};

const byService = (a: Coverage, b: Coverage): number => (a.service < b.service ? -1 : a.service > b.service ? 1 : 0);

/**
 * One discovery pass over a CAI scope.
 *
 * @param source - the port onto CAI; in tests, a replay of recorded pages.
 * @param options - the scope and the optional type / query filters.
 * @returns the merged assets and one coverage row per service, failures included.
 */
export const discover = async (source: CaiSource, options: DiscoverOptions): Promise<DiscoveryResult> => {
  const search = await drain(
    source.searchAllResources({
      scope: options.scope,
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.assetTypes === undefined ? {} : { assetTypes: options.assetTypes }),
      pageSize: SEARCH_PAGE_SIZE,
      readMask: { paths: SEARCH_READ_MASK },
    }),
    assetOfSearchResult,
    CAI_SERVICE,
  );
  const listed = await drain(
    source.listAssets({
      parent: options.scope,
      contentType: LIST_CONTENT_TYPE,
      ...(options.listAssetTypes === undefined ? {} : { assetTypes: options.listAssetTypes }),
      pageSize: SEARCH_PAGE_SIZE,
    }),
    assetOfAsset,
    CAI_SERVICE,
  );

  // The search index wins on fields both reads carry; `listAssets` fills the gaps.
  const merged = new Map<string, GcpAsset>();
  for (const asset of [...listed.rows, ...search.rows]) {
    const previous = merged.get(asset.name);
    merged.set(asset.name, previous === undefined ? asset : Object.freeze({ ...previous, ...asset }));
  }
  const assets = Object.freeze([...merged.values()]);
  const failures = [search.failure, listed.failure].filter(defined);
  const coverage = [...okCoverage(assets, new Set(failures.map((row) => row.service))), ...failures].sort(byService);
  return { assets, coverage: Object.freeze(coverage) };
};
