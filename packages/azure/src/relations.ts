// SPDX-License-Identifier: MIT

/**
 * Edges between Azure resources, read out of `properties`.
 *
 * Containment does not come from here — `arm-id.ts` already has it, because an
 * ARM id *is* the containment path. What is left is the wiring Azure states as
 * cross-references inside a resource's properties: the subnet a NIC sits in,
 * the public IP it fronts, the NSG that filters it, the disks and NICs a VM
 * owns, the subnet a flexible server is injected into.
 *
 * Every rule follows the same two constraints:
 *
 * - **Only one end declares the edge.** Azure often states a relation from both
 *   sides (a NIC names its subnet, a subnet lists its NICs). Deriving from both
 *   would produce the same edge twice under two keys, so each rule picks the
 *   end that owns the reference and the index deduplicates what is left.
 * - **Never point at a resource the discovery did not see.** A reference to a
 *   resource outside the scope that was read resolves to nothing, and an edge
 *   with a dangling end fails snapshot validation downstream. Those references
 *   are dropped, not invented.
 */
import type { Relationship, RelType, Resource } from '@mihari/cloudmap';

import { parseArmId } from './arm-id.js';
import type { ArgRow } from './types.js';

/** Lower-cased ARM id -> the engine id of the resource, for rows in this batch. */
export type AzureIndex = ReadonlyMap<string, string>;

/** Indexes a normalised batch by its ARM ids. */
export const buildIndex = (resources: readonly Resource[]): AzureIndex =>
  new Map(resources.map((resource) => [resource.nativeId, resource.id]));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Reads a dotted path out of a properties bag. */
const at = (bag: unknown, ...path: readonly string[]): unknown =>
  path.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), bag);

/** The `{ id }` references found at a path, whether it holds one object or a list. */
const refsAt = (bag: unknown, ...path: readonly string[]): readonly string[] => {
  const value = at(bag, ...path);
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => {
    const id = isRecord(item) ? item['id'] : undefined;
    return typeof id === 'string' && id !== '' ? [id] : [];
  });
};

/** One derivation rule: for rows of `type`, the references at `path` mean `rel`. */
interface Rule {
  /** ARM type the rule applies to; `*` for every type. */
  readonly type: string;
  /** Path inside `properties` holding the reference or the list of them. */
  readonly path: readonly string[];
  /** Edge emitted for each reference found. */
  readonly rel: RelType;
}

/**
 * The derivation table.
 *
 * It is a table rather than a switch so that adding an Azure service is one
 * row, and so the whole surface of what this package infers is readable at a
 * glance during a review.
 */
export const RULES: readonly Rule[] = Object.freeze([
  // A NIC is the join point of the Azure network model: it names its subnet,
  // the public IP it fronts and the NSG that filters it.
  { type: 'microsoft.network/networkinterfaces', path: ['ipConfigurations', 'properties', 'subnet'], rel: 'attached_to' },
  { type: 'microsoft.network/networkinterfaces', path: ['ipConfigurations', 'properties', 'publicIPAddress'], rel: 'exposes' },
  { type: 'microsoft.network/networkinterfaces', path: ['networkSecurityGroup'], rel: 'secured_by' },
  { type: 'microsoft.network/virtualnetworks/subnets', path: ['networkSecurityGroup'], rel: 'secured_by' },
  { type: 'microsoft.network/virtualnetworks/subnets', path: ['routeTable'], rel: 'routes_to' },
  { type: 'microsoft.network/virtualnetworks/subnets', path: ['natGateway'], rel: 'routes_to' },

  // Compute owns its NICs and its disks.
  { type: 'microsoft.compute/virtualmachines', path: ['networkProfile', 'networkInterfaces'], rel: 'attached_to' },
  { type: 'microsoft.compute/virtualmachines', path: ['storageProfile', 'osDisk', 'managedDisk'], rel: 'attached_to' },
  { type: 'microsoft.compute/virtualmachines', path: ['storageProfile', 'dataDisks', 'managedDisk'], rel: 'attached_to' },
  { type: 'microsoft.compute/virtualmachines', path: ['availabilitySet'], rel: 'member_of' },
  { type: 'microsoft.compute/disks', path: ['diskEncryptionSetId'], rel: 'secured_by' },

  // Load balancers and gateways point at what they front.
  { type: 'microsoft.network/loadbalancers', path: ['frontendIPConfigurations', 'properties', 'publicIPAddress'], rel: 'exposes' },
  { type: 'microsoft.network/loadbalancers', path: ['frontendIPConfigurations', 'properties', 'subnet'], rel: 'attached_to' },
  { type: 'microsoft.network/applicationgateways', path: ['gatewayIPConfigurations', 'properties', 'subnet'], rel: 'attached_to' },
  { type: 'microsoft.network/applicationgateways', path: ['frontendIPConfigurations', 'properties', 'publicIPAddress'], rel: 'exposes' },
  { type: 'microsoft.network/natgateways', path: ['publicIpAddresses'], rel: 'exposes' },
  { type: 'microsoft.network/privateendpoints', path: ['subnet'], rel: 'attached_to' },
  { type: 'microsoft.network/privateendpoints', path: ['privateLinkServiceConnections', 'properties', 'privateLinkServiceId'], rel: 'depends_on' },
  { type: 'microsoft.network/virtualnetworks/virtualnetworkpeerings', path: ['remoteVirtualNetwork'], rel: 'peers_with' },

  // Managed services injected into a customer network say so in their own way.
  { type: 'microsoft.dbforpostgresql/flexibleservers', path: ['network', 'delegatedSubnetResourceId'], rel: 'attached_to' },
  { type: 'microsoft.dbformysql/flexibleservers', path: ['network', 'delegatedSubnetResourceId'], rel: 'attached_to' },
  { type: 'microsoft.containerservice/managedclusters', path: ['agentPoolProfiles', 'vnetSubnetID'], rel: 'attached_to' },
  { type: 'microsoft.web/sites', path: ['virtualNetworkSubnetId'], rel: 'attached_to' },
  { type: 'microsoft.web/sites', path: ['serverFarmId'], rel: 'runs_on' },
  { type: 'microsoft.app/containerapps', path: ['environmentId'], rel: 'runs_on' },

  // `managedBy` is Azure stating ownership outright, on any type.
  { type: '*', path: ['__managedBy'], rel: 'depends_on' },
]);

/** A reference may be an `{ id }` object or a bare id string; both are accepted. */
const referencesOf = (properties: unknown, path: readonly string[]): readonly string[] => {
  const direct = at(properties, ...path);
  if (typeof direct === 'string' && direct !== '') return [direct];
  if (Array.isArray(direct) && direct.every((item) => typeof item === 'string')) return direct as readonly string[];
  const nested = refsAt(properties, ...path);
  if (nested.length > 0) return nested;
  // `ipConfigurations.properties.subnet` means "for each ipConfiguration, its
  // properties.subnet"; ARG returns the list, so fan out over it by hand.
  const [head, ...rest] = path;
  if (head === undefined || rest.length === 0) return [];
  const list = at(properties, head);
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => referencesOf(item, rest));
};

const relationship = (type: RelType, from: string, to: string): Relationship => ({
  key: `${type}|${from}|${to}`,
  type,
  from,
  to,
  confidence: 'authoritative',
  source: 'azure-arg',
});

/**
 * Derives every edge the batch states.
 *
 * @param rows - the ARG rows, as returned.
 * @param index - the batch indexed by ARM id, from {@link buildIndex}.
 * @returns the edges, deduplicated by key, in rule then row order.
 */
export const deriveRelationships = (rows: readonly ArgRow[], index: AzureIndex): readonly Relationship[] => {
  const edges = new Map<string, Relationship>();

  for (const row of rows) {
    const parsed = parseArmId(row.id);
    const from = index.get(parsed?.normalised ?? row.id.toLowerCase());
    if (from === undefined) continue;
    const type = (parsed?.type ?? row.type).toLowerCase();
    // `managedBy` sits beside `properties`, not inside it; splice it in so one
    // table can express both without a second code path.
    const properties = { ...(row.properties ?? {}), __managedBy: row.managedBy ?? undefined };

    for (const rule of RULES) {
      if (rule.type !== '*' && rule.type !== type) continue;
      for (const reference of referencesOf(properties, rule.path)) {
        const target = parseArmId(reference);
        const to = index.get(target?.normalised ?? reference.toLowerCase());
        // A reference out of the discovered scope: drop it rather than emit a
        // dangling edge that snapshot validation would reject.
        if (to === undefined || to === from) continue;
        const edge = relationship(rule.rel, from, to);
        if (!edges.has(edge.key)) edges.set(edge.key, edge);
      }
    }
  }
  return [...edges.values()];
};
