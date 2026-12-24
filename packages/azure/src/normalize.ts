// SPDX-License-Identifier: MIT

/**
 * ARG rows onto the engine model.
 *
 * Three decisions carry most of the weight here.
 *
 * **Everything is lower-cased.** ARM ids are case-insensitive and different
 * Azure APIs spell the same id differently — `resourceGroups` here,
 * `resourcegroups` there. The engine hashes `nativeId` into the resource id, so
 * two spellings would be two nodes for one machine. Lower-casing at the door
 * makes that impossible.
 *
 * **The parent comes from the id, not from a guess.** `arm-id.ts` reads the
 * containment path straight out of the ARM id, so a subnet is hinted at its
 * virtual network and a virtual machine at its resource group before any edge
 * is derived. The engine's containment pass then resolves those hints.
 *
 * **`properties` is narrowed twice.** The KQL projection already limits what
 * comes back, and `scrubRaw` limits what is kept per type. A discovery agent
 * that shipped `properties` wholesale would eventually ship a connection
 * string, and this package must never be the reason a secret leaves a tenant.
 */
import { buildUrn, rawHash, resourceId, scrubRaw } from '@mihari/cloudmap';
import type { Resource, Scope, State } from '@mihari/cloudmap';

/** The engine's network facts, named off `Resource` because the engine exports no alias for it. */
type NetworkFacts = NonNullable<Resource['network']>;

import { parseArmId } from './arm-id.js';
import type { ArgRow } from './types.js';
import { typeInfo } from './registry.js';

/** Everything a batch of rows shares. */
export interface NormalizeContext {
  /** Instant stamped on every row of the batch. */
  readonly observedAt: string;
}

/** Options of {@link newContext}. */
export interface ContextOptions {
  /** Instant stamped on every row; now by default. */
  readonly observedAt?: string;
}

/** Builds the per-batch context. */
export const newContext = (options: ContextOptions = {}): NormalizeContext =>
  Object.freeze({ observedAt: options.observedAt ?? new Date().toISOString() });

/** The engine id of an Azure resource, from its type, subscription and ARM id. */
export const idOf = async (type: string, nativeId: string, subscription: string): Promise<string> =>
  await resourceId('azure', typeInfo(type).typeKey, subscription, nativeId);

/**
 * Lifecycle states Azure reports, mapped onto the engine's.
 *
 * Azure spells provisioning state differently per resource provider, which is
 * why this table is by *value* rather than by property: `Succeeded` from ARM
 * and `Ready` from the PostgreSQL provider both mean the resource is usable.
 */
const STATE_BY_RAW: Readonly<Record<string, State>> = Object.freeze({
  succeeded: 'running',
  running: 'running',
  ready: 'available',
  enabled: 'available',
  available: 'available',
  online: 'available',
  active: 'available',
  updating: 'pending',
  creating: 'creating',
  provisioning: 'creating',
  accepted: 'pending',
  deleting: 'deleting',
  disabled: 'stopped',
  stopped: 'stopped',
  deallocated: 'stopped',
  failed: 'error',
  canceled: 'error',
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const asString = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const asNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Reads a dotted path out of a nested `properties` bag. */
const at = (bag: unknown, ...path: readonly string[]): unknown =>
  path.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), bag);

/** The raw state string Azure reported, whichever property it put it in. */
export const rawStateOf = (properties: unknown): string | undefined =>
  asString(at(properties, 'provisioningState')) ??
  asString(at(properties, 'state')) ??
  asString(at(properties, 'status')) ??
  asString(at(properties, 'diskState'));

/** The engine state of a row; `unknown` when Azure reported nothing recognisable. */
export const stateOf = (properties: unknown): State => {
  const raw = rawStateOf(properties);
  return raw === undefined ? 'unknown' : (STATE_BY_RAW[raw.toLowerCase()] ?? 'unknown');
};

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_IPV4 = /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;

/** Walks a properties bag collecting the address-shaped leaves the model carries. */
const collectNetwork = (properties: unknown): NetworkFacts => {
  const privateIps = new Set<string>();
  const publicIps = new Set<string>();
  const dnsNames = new Set<string>();

  const visit = (value: unknown, key: string): void => {
    if (typeof value === 'string') {
      if (key === 'privateIPAddress' && IPV4.test(value)) privateIps.add(value);
      // `ipAddress` on a public IP resource is public by definition; elsewhere
      // the RFC 1918 shape decides, because Azure reuses the property name.
      else if (key === 'ipAddress' && IPV4.test(value)) (PRIVATE_IPV4.test(value) ? privateIps : publicIps).add(value);
      else if (key === 'fullyQualifiedDomainName' || key === 'hostName' || key === 'dnsName') dnsNames.add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
      return;
    }
    if (isRecord(value)) {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    }
  };
  visit(properties, '');
  return { privateIps: [...privateIps], publicIps: [...publicIps], dnsNames: [...dnsNames] };
};

/** The `vmId` a row states of itself, lower-cased like every other id of this package; none for most types. */
const vmIdOf = (properties: unknown): readonly string[] => {
  const vmId = asString(at(properties, 'vmId'));
  return vmId === undefined ? [] : [vmId.toLowerCase()];
};

const emptied = <T extends object>(value: T | undefined): T | undefined =>
  value === undefined || Object.keys(value).length === 0 ? undefined : value;

/** Size facts Azure states outright; never inferred from a SKU name. */
const sizeOf = (properties: unknown): { readonly storageGb?: number } | undefined =>
  emptied({
    ...((): { storageGb?: number } => {
      const gb = asNumber(at(properties, 'diskSizeGB')) ?? asNumber(at(properties, 'storage', 'storageSizeGB'));
      return gb === undefined ? {} : { storageGb: gb };
    })(),
  });

/** Drops the `undefined` entries an optional model field must simply not have. */
const compact = <T extends object>(value: Record<string, unknown>): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

/**
 * Normalises one ARG row.
 *
 * @param row - the row as ARG returned it.
 * @param context - the per-batch context.
 * @returns the engine resource, with its parent hinted from the ARM id path.
 * @throws CloudmapError never: an unparsable id falls back to the row's own fields.
 */
export const normalizeRow = async (row: ArgRow, context: NormalizeContext): Promise<Resource> => {
  const parsed = parseArmId(row.id);
  const nativeId = parsed?.normalised ?? row.id.toLowerCase();
  const type = (parsed?.type ?? row.type).toLowerCase();
  const subscription = (parsed?.subscription !== undefined && parsed.subscription !== '' ? parsed.subscription : (row.subscriptionId ?? '')).toLowerCase();
  const resolved = typeInfo(type);
  const properties = row.properties ?? {};
  const network = collectNetwork(properties);
  const zone = row.zones?.[0];
  const region = row.location;
  const scrubbed = scrubRaw(properties, { provider: 'azure', type });
  const resourceGroup = parsed?.resourceGroup ?? row.resourceGroup ?? null;
  const local = resourceGroup === null ? row.name : `${resourceGroup}/${row.name}`;
  const hasNetwork = network.privateIps.length + network.publicIps.length + network.dnsNames.length > 0;

  return compact<Resource>({
    id: await idOf(type, nativeId, subscription),
    urn: buildUrn(compact({ provider: 'azure', account: subscription, region, type, local })),
    nativeId,
    // The public address and the FQDN are how a telemetry or DNS record joins
    // back onto this row later, so both travel as aliases. So does the id a
    // virtual machine reports of itself: its metadata service gives the same
    // `vmId`, which a collector on the machine sends as `host.id`.
    akas: [...network.publicIps, ...network.dnsNames, ...vmIdOf(properties)],
    provider: 'azure',
    type,
    kind: resolved.kind,
    category: resolved.category,
    service: resolved.service,
    name: row.name,
    scope: compact<Scope>({ provider: 'azure', account: subscription, region: region ?? undefined, zone: zone ?? undefined }),
    parentId: parsed?.parent === undefined || parsed.parent === null ? null : await parentIdOf(parsed.parent, subscription),
    state: stateOf(properties),
    stateRaw: rawStateOf(properties),
    tags: row.tags ?? {},
    network: hasNetwork ? network : undefined,
    exposure: network.publicIps.length > 0 ? 'public' : hasNetwork ? 'internal' : 'unknown',
    size: sizeOf(properties),
    raw: scrubbed.raw,
    rawHash: await rawHash(scrubbed.raw),
    provenance: { source: 'azure-arg', observedAt: context.observedAt },
  });
};

/** The engine id of the container an ARM id points at. */
const parentIdOf = async (parentArmId: string, subscription: string): Promise<string | null> => {
  const parent = parseArmId(parentArmId);
  if (parent === undefined) return null;
  return await idOf(parent.type, parent.normalised, parent.subscription === '' ? subscription : parent.subscription);
};
