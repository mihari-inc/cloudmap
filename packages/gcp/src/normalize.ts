// SPDX-License-Identifier: MIT

/**
 * CAI assets onto the engine's model.
 *
 * Three things are decided here and nowhere else: the id (the engine's
 * `resourceId` over the project and the full resource name), the placement (CAI
 * hands one `location` which is either a region or a zone), and the parent —
 * which is read straight out of the ancestry CAI computed, never re-derived
 * from a name.
 *
 * `raw` carries the metadata `rawOf` names and nothing else: the placement,
 * the state, the two dates, the network tags, the parent and the searchable
 * attributes. The id a Compute Engine instance reports of itself, which
 * `discovery.ts` reads off its `listAssets` row, travels as an alias and
 * nowhere else.
 */
import { buildUrn, rawHash, resourceId } from '@mihari/cloudmap';
import type { Resource, State } from '@mihari/cloudmap';

import { INSTANCE_TYPE, PROVIDER_ID, SOURCE } from './cai-types.js';
import type { GcpAsset } from './cai-types.js';
import { isScopeAsset, parentAncestor, parseAncestor, scopeFullName, scopeRows } from './ancestors.js';
import type { Ancestor } from './ancestors.js';
import { typeInfo } from './registry.js';

/** Options of {@link normalizeAssets}. */
export interface NormalizeOptions {
  /** Instant stamped on every row; defaults to now. */
  readonly observedAt?: string;
}

const ZONE_SUFFIX = /-[a-z]$/;

/** The zone of a CAI `location`, or `undefined` when the location is a region or a multi-region. */
export const zoneOf = (location: string | undefined): string | undefined =>
  location !== undefined && ZONE_SUFFIX.test(location) && location.includes('-') ? location : undefined;

/**
 * The region of a CAI `location`.
 *
 * A zone is its region plus a `-<letter>` suffix, so the region is the zone
 * without it. A multi-region (`eu`, `us`) is returned unchanged rather than
 * split into something that does not exist.
 */
export const regionOf = (location: string | undefined): string | undefined =>
  location === undefined ? undefined : zoneOf(location) === undefined ? location : location.replace(ZONE_SUFFIX, '');

/** CAI state words onto the engine's lifecycle vocabulary. Unrecognised words stay `unknown`, never guessed. */
const STATES: Readonly<Record<string, State>> = Object.freeze({
  RUNNING: 'running',
  RUNNABLE: 'running',
  ACTIVE: 'running',
  ONLINE: 'running',
  SERVING: 'running',
  READY: 'available',
  AVAILABLE: 'available',
  STAGING: 'pending',
  PENDING: 'pending',
  QUEUED: 'pending',
  REPAIRING: 'pending',
  PROVISIONING: 'creating',
  CREATING: 'creating',
  CREATION_IN_PROGRESS: 'creating',
  DELETING: 'deleting',
  DELETE_REQUESTED: 'deleting',
  STOPPING: 'stopped',
  STOPPED: 'stopped',
  SUSPENDED: 'stopped',
  TERMINATED: 'terminated',
  DELETED: 'terminated',
  FAILED: 'error',
  ERROR: 'error',
});

/** The engine state of a CAI state word. */
export const stateOf = (raw: string | undefined): State => (raw === undefined ? 'unknown' : (STATES[raw.toUpperCase()] ?? 'unknown'));

const NAME_PREFIX = '//';

/**
 * The provider-local part of a full resource name.
 *
 * `//compute.googleapis.com/projects/p/zones/z/instances/i` →
 * `projects/p/zones/z/instances/i`; a bucket's `//storage.googleapis.com/b` → `b`.
 */
export const localNameOf = (fullName: string): string => {
  const withoutScheme = fullName.startsWith(NAME_PREFIX) ? fullName.slice(NAME_PREFIX.length) : fullName;
  const slash = withoutScheme.indexOf('/');
  return slash < 0 ? withoutScheme : withoutScheme.slice(slash + 1);
};

/** Display name of a row: what CAI called it, else the last segment of its name. */
const displayNameOf = (asset: GcpAsset): string =>
  asset.displayName ?? localNameOf(asset.name).split('/').filter(Boolean).at(-1) ?? asset.name;

/** The project a row is billed and scoped to: the nearest project ancestor, else the scope's own id. */
const accountOf = (asset: GcpAsset): string => {
  for (const entry of asset.ancestors) {
    const parsed = parseAncestor(entry);
    if (parsed?.kind === 'project') return parsed.id;
  }
  const own = parseAncestor(asset.ancestors[0] ?? '');
  return own?.id ?? 'unknown';
};

/** Metadata kept in `raw`: what the read mask asked for, minus what became a first-class field. */
const rawOf = (asset: GcpAsset): Readonly<Record<string, unknown>> =>
  Object.freeze({
    assetType: asset.assetType,
    ...(asset.location === undefined ? {} : { location: asset.location }),
    ...(asset.state === undefined ? {} : { state: asset.state }),
    ...(asset.createTime === undefined ? {} : { createTime: asset.createTime }),
    ...(asset.updateTime === undefined ? {} : { updateTime: asset.updateTime }),
    ...(asset.networkTags === undefined ? {} : { networkTags: [...asset.networkTags] }),
    ...(asset.parentFullResourceName === undefined ? {} : { parentFullResourceName: asset.parentFullResourceName }),
    ...(asset.additionalAttributes === undefined ? {} : { additionalAttributes: asset.additionalAttributes }),
  });

const NETWORK_TYPE = 'compute.googleapis.com/Network';
const SUBNET_TYPE = 'compute.googleapis.com/Subnetwork';

/**
 * Cross-system aliases.
 *
 * A GCE VM is carried as the `gce://project/zone/instance` string a Kubernetes
 * node writes in `spec.providerID`, so a cluster discovered by the Kubernetes
 * provider and the project discovered here can be joined on one exact value.
 * It is also carried as the id it reports of itself, which is the `host.id` of
 * the telemetry a collector on it sends.
 */
const akasOf = (asset: GcpAsset, account: string): string[] => {
  const local = localNameOf(asset.name);
  if (asset.assetType !== INSTANCE_TYPE) return [local];
  const zone = zoneOf(asset.location);
  return [local, ...(zone === undefined ? [] : [`gce://${account}/${zone}/${displayNameOf(asset)}`]), ...(asset.instanceId === undefined ? [] : [asset.instanceId])];
};

/** The id of every row, keyed by full resource name — the index the parent links are resolved through. */
export type IdIndex = ReadonlyMap<string, string>;

const idOf = async (asset: GcpAsset): Promise<string> => await resourceId(PROVIDER_ID, asset.assetType, accountOf(asset), asset.name);

/** Builds the `full resource name → engine id` index of a batch. */
export const buildIdIndex = async (assets: readonly GcpAsset[]): Promise<IdIndex> =>
  new Map(await Promise.all(assets.map(async (asset) => [asset.name, await idOf(asset)] as const)));

const parentIdOf = (asset: GcpAsset, ids: IdIndex): string | null => {
  const parent: Ancestor | undefined = parentAncestor(asset);
  return parent === undefined ? null : (ids.get(scopeFullName(parent)) ?? null);
};

const placementOf = (asset: GcpAsset, ids: IdIndex): Resource['placement'] => {
  const parent = asset.parentFullResourceName;
  if (parent === undefined) return undefined;
  const id = ids.get(parent);
  if (id === undefined) return undefined;
  if (asset.assetType === SUBNET_TYPE || parent.includes('/networks/')) return { networkId: id };
  return undefined;
};

/**
 * Normalises one asset. The id index must already hold every row of the batch,
 * including the synthesised scopes, or a parent link silently becomes `null`.
 */
export const normalizeAsset = async (asset: GcpAsset, ids: IdIndex, observedAt: string): Promise<Resource> => {
  const account = accountOf(asset);
  const resolved = typeInfo(asset.assetType);
  const region = regionOf(asset.location);
  const zone = zoneOf(asset.location);
  const raw = rawOf(asset);
  const placement = placementOf(asset, ids);
  return {
    id: ids.get(asset.name) ?? (await idOf(asset)),
    urn: buildUrn({
      provider: PROVIDER_ID,
      account,
      ...(asset.location === undefined ? {} : { region: asset.location }),
      type: asset.assetType,
      local: localNameOf(asset.name),
    }),
    nativeId: asset.name,
    akas: akasOf(asset, account),
    provider: PROVIDER_ID,
    type: asset.assetType,
    kind: resolved.kind,
    category: resolved.category,
    service: resolved.service,
    name: displayNameOf(asset),
    scope: {
      provider: PROVIDER_ID,
      account,
      ...(region === undefined ? {} : { region }),
      ...(zone === undefined ? {} : { zone }),
    },
    parentId: parentIdOf(asset, ids),
    ...(placement === undefined ? {} : { placement }),
    state: stateOf(asset.state),
    ...(asset.state === undefined ? {} : { stateRaw: asset.state }),
    tags: { ...(asset.labels ?? {}) },
    ...(asset.createTime === undefined ? {} : { createdAt: asset.createTime }),
    // CAI metadata alone never proves reachability: the fields that would
    // (a forwarding rule's scheme, a bucket's IAM policy) live in bodies this
    // package does not read, so the honest answer is `unknown`.
    exposure: 'unknown',
    raw,
    rawHash: await rawHash(raw),
    provenance: { source: SOURCE, observedAt },
  };
};

/**
 * Normalises a batch, synthesising the organization / folder / project rows the
 * ancestry names so the containment tree has its interior nodes.
 *
 * @param assets - the discovered assets.
 * @param options - the instant to stamp.
 * @returns the scope rows first, outermost first, then the assets in input order.
 */
export const normalizeAssets = async (assets: readonly GcpAsset[], options: NormalizeOptions = {}): Promise<readonly Resource[]> => {
  const observedAt = options.observedAt ?? new Date().toISOString();
  const all = [...scopeRows(assets), ...assets];
  const ids = await buildIdIndex(all);
  return Object.freeze(await Promise.all(all.map(async (asset) => await normalizeAsset(asset, ids, observedAt))));
};

/** `true` when a normalised row came from a synthesised scope rather than a discovered asset. */
export const isScopeRow = (resource: Resource): boolean => isScopeAsset(resource.type);
