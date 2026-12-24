// SPDX-License-Identifier: MIT

/**
 * The Cloud Asset Inventory shapes this package consumes, restated here.
 *
 * They are restated rather than imported from `@google-cloud/asset` for the
 * reason the Kubernetes package restates `KubeObject`: the SDK stays on the
 * customer side of the wire, behind {@link CaiSource}, so the engine, the
 * fixtures and every test in this package run with no Google dependency and no
 * credential in sight. The field names are CAI's own, so a recorded response
 * pastes in verbatim.
 */

/** Provider identifier used in resource ids and the wire contract. */
export const PROVIDER_ID = 'gcp' as const;

/** `Resource.provenance.source` of every row this package emits. */
export const SOURCE = 'gcp-cai' as const;

/**
 * Page size asked of `searchAllResources`. 500 is the CAI maximum: a smaller
 * page multiplies round trips over an estate whose interesting size is tens of
 * thousands of assets, and a larger one is silently clamped by the service.
 */
export const SEARCH_PAGE_SIZE = 500;

/**
 * The `readMask` sent with every search page.
 *
 * CAI returns `versionedResources` — the full resource body — when the mask
 * asks for `*`. This product never wants a data plane, so the mask enumerates
 * the placement, naming and ancestry fields and nothing else. Narrowing it also
 * cuts the response by an order of magnitude on a large estate.
 */
export const SEARCH_READ_MASK: readonly string[] = Object.freeze([
  'name',
  'assetType',
  'project',
  'folders',
  'organization',
  'displayName',
  'location',
  'labels',
  'networkTags',
  'state',
  'createTime',
  'updateTime',
  'parentFullResourceName',
  'parentAssetType',
  'kmsKeys',
  'additionalAttributes',
]);

/** The asset type of a Compute Engine VM. */
export const INSTANCE_TYPE = 'compute.googleapis.com/Instance';

/** `listAssets` content type this package asks for. Never `RESOURCE_DATA` or `IAM_POLICY`. */
export const LIST_CONTENT_TYPE = 'RESOURCE' as const;

/** One row of `searchAllResources` (CAI `ResourceSearchResult`), fields as CAI spells them. */
export interface ResourceSearchResult {
  /** Full resource name: `//compute.googleapis.com/projects/p/zones/z/instances/i`. */
  readonly name: string;
  /** CAI asset type: `compute.googleapis.com/Instance`. */
  readonly assetType: string;
  /** `projects/<number>` or `projects/<id>` the asset lives in. */
  readonly project?: string;
  /** Containing folders, innermost first: `['folders/5566778899', 'folders/412299887766']`. */
  readonly folders?: readonly string[];
  /** `organizations/<number>`. */
  readonly organization?: string;
  readonly displayName?: string;
  /** Region or zone; absent for a global asset. */
  readonly location?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly networkTags?: readonly string[];
  readonly state?: string;
  readonly createTime?: string;
  readonly updateTime?: string;
  readonly parentFullResourceName?: string;
  readonly parentAssetType?: string;
  readonly kmsKeys?: readonly string[];
  readonly additionalAttributes?: Readonly<Record<string, unknown>>;
}

/** One row of `listAssets(RESOURCE)` (CAI `Asset`). */
export interface Asset {
  readonly name: string;
  readonly assetType: string;
  /**
   * Ancestry, innermost first, the asset's own project first:
   * `['projects/p', 'folders/f', 'organizations/o']`. CAI computes it; this
   * package never re-derives containment from a resource name.
   */
  readonly ancestors?: readonly string[];
  readonly updateTime?: string;
  readonly resource?: {
    readonly version?: string;
    readonly discoveryName?: string;
    readonly location?: string;
    readonly parent?: string;
    readonly data?: Readonly<Record<string, unknown>>;
  };
}

/**
 * The join of both CAI reads: one asset with an explicit ancestry.
 *
 * `searchAllResources` carries the ancestry split across `project` / `folders`
 * / `organization`; `listAssets` carries it in one `ancestors[]`. Everything
 * downstream sees this single shape, with `ancestors[]` always populated.
 */
export interface GcpAsset {
  readonly name: string;
  readonly assetType: string;
  /** Innermost first, own scope first, organization last. Never empty for a discovered asset. */
  readonly ancestors: readonly string[];
  readonly displayName?: string;
  readonly location?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly networkTags?: readonly string[];
  readonly state?: string;
  readonly createTime?: string;
  readonly updateTime?: string;
  readonly parentFullResourceName?: string;
  readonly additionalAttributes?: Readonly<Record<string, unknown>>;
  /**
   * The numeric id a Compute Engine instance reports of itself, which its
   * metadata server gives it and a collector on it sends as `host.id`. Only
   * `listAssets` carries it; the search index does not.
   */
  readonly instanceId?: string;
}
