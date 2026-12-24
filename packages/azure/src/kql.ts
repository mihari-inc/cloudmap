// SPDX-License-Identifier: MIT

/**
 * The two KQL queries this provider runs.
 *
 * ARG exposes the estate through named tables. `ResourceContainers` holds the
 * management hierarchy — management groups, subscriptions, resource groups —
 * and `Resources` holds everything inside it. Both are read, in that order,
 * because a resource group row carries the tags and the location a resource
 * row only references.
 *
 * Every query **projects an explicit column list**. That is a privacy
 * decision, not a performance one: `properties` is the one free-form column,
 * and taking it wholesale is how a discovery agent ends up shipping connection
 * strings. The normaliser allowlists inside it per type, and `scrubRaw` in the
 * engine takes a second pass, but the narrowest sensible projection here is the
 * first of the three gates.
 *
 * The ordering is explicit too: `$skipToken` paging is only coherent over a
 * stable sort, and `id` is the one column guaranteed unique.
 */

/** Columns both queries project. */
const COLUMNS = ['id', 'name', 'type', 'location', 'subscriptionId', 'resourceGroup', 'tags', 'properties'].join(', ');

/**
 * The management hierarchy: subscriptions and resource groups.
 *
 * Management groups are not in `ResourceContainers` for every tenant, so the
 * chain above a subscription is left to `Microsoft.Management` when the agent
 * is granted it, rather than being inferred here.
 */
export const CONTAINERS_QUERY = [
  'ResourceContainers',
  "| where type in~ ('microsoft.resources/subscriptions', 'microsoft.resources/subscriptions/resourcegroups')",
  `| project ${COLUMNS}`,
  '| order by id asc',
].join('\n');

/**
 * Every resource, with the few extra columns that carry topology.
 *
 * `managedBy` is the ARM id of the resource that owns this one (a scale set
 * owns its instances, an AKS cluster owns its node resource group), which is a
 * containment edge Azure states outright; `zones`, `sku` and `kind` carry
 * placement and sizing the normaliser reads.
 */
export const RESOURCES_QUERY = [
  'Resources',
  `| project ${COLUMNS}, zones, managedBy, kind, sku, identity`,
  '| order by id asc',
].join('\n');

/** The subscriptions the caller's credential can see, for the batching pass. */
export const SUBSCRIPTIONS_QUERY = [
  'ResourceContainers',
  "| where type =~ 'microsoft.resources/subscriptions'",
  '| project subscriptionId, name, properties',
  '| order by subscriptionId asc',
].join('\n');
