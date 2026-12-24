// SPDX-License-Identifier: MIT

/**
 * ARM resource ids, and the containment tree that is already inside them.
 *
 * An ARM id is not an opaque string: it is the path of the resource down the
 * management hierarchy, so the parent of a row can be read off its own id with
 * no second API call and no guessing —
 *
 * ```
 * /subscriptions/<sub>/resourceGroups/<rg>/providers/<ns>/<type>/<name>
 *                                                          └ child ┘
 * ```
 *
 * Every `/<type>/<name>` pair after `providers/` is one level: a subnet's
 * parent is its virtual network, not the resource group, and dropping the last
 * pair yields the parent's id verbatim. That is why containment here needs no
 * heuristic — unlike the relations of `relations.ts`, which do have to read
 * properties.
 *
 * ARM ids are case-insensitive, and the same resource comes back spelled
 * differently by different APIs. Everything this module returns is therefore
 * **lower-cased**, which is also what the engine's contract asks of an Azure
 * `nativeId`, so two spellings of one resource hash to one id.
 */

/** An ARM id split into the parts the model needs. */
export interface ArmId {
  /** Subscription GUID, lower-cased; empty for a management group. */
  readonly subscription: string;
  /** Resource group name, lower-cased; `null` for a subscription-scoped resource. */
  readonly resourceGroup: string | null;
  /** Full ARM type, lower-cased (`microsoft.network/virtualnetworks/subnets`). */
  readonly type: string;
  /** Leaf name, as spelled in the id. */
  readonly name: string;
  /** Normalised ARM id of the container one level up; `null` at the root. */
  readonly parent: string | null;
  /** The whole id, lower-cased. */
  readonly normalised: string;
}

/** Synthetic ARM type of a subscription row (ARG reports it on `ResourceContainers`). */
export const SUBSCRIPTION_TYPE = 'microsoft.resources/subscriptions';
/** ARM type of a resource group row. */
export const RESOURCE_GROUP_TYPE = 'microsoft.resources/subscriptions/resourcegroups';
/** ARM type of a management group row. */
export const MANAGEMENT_GROUP_TYPE = 'microsoft.management/managementgroups';

/** Normalised id of a subscription. */
export const subscriptionId = (subscription: string): string => `/subscriptions/${subscription.toLowerCase()}`;

/** Normalised id of a resource group. */
export const resourceGroupId = (subscription: string, resourceGroup: string): string =>
  `${subscriptionId(subscription)}/resourcegroups${`/${resourceGroup}`.toLowerCase()}`;

/** Normalised id of a management group. */
export const managementGroupId = (name: string): string => `/providers/${MANAGEMENT_GROUP_TYPE}/${name.toLowerCase()}`;

/** Splits on `/`, dropping the empty head a leading slash produces. */
const segmentsOf = (id: string): readonly string[] => id.split('/').filter((segment) => segment !== '');

/**
 * Parses an ARM id.
 *
 * @param raw - the id as a provider spelled it.
 * @returns the parsed parts, or `undefined` when `raw` is not an ARM id — an
 * unparsable id is never guessed at, because a wrong parent is worse than none.
 */
export const parseArmId = (raw: string): ArmId | undefined => {
  const segments = segmentsOf(raw);
  if (segments.length < 2) return undefined;
  const head = (segments[0] ?? '').toLowerCase();

  if (head === 'providers' && (segments[1] ?? '').toLowerCase() === 'microsoft.management') {
    // /providers/Microsoft.Management/managementGroups/<name>
    const name = segments[3];
    if (segments.length !== 4 || (segments[2] ?? '').toLowerCase() !== 'managementgroups' || name === undefined) return undefined;
    return Object.freeze({ subscription: '', resourceGroup: null, type: MANAGEMENT_GROUP_TYPE, name, parent: null, normalised: managementGroupId(name) });
  }

  if (head !== 'subscriptions') return undefined;
  const subscription = (segments[1] ?? '').toLowerCase();
  if (subscription === '') return undefined;

  // /subscriptions/<sub>
  if (segments.length === 2) {
    return Object.freeze({ subscription, resourceGroup: null, type: SUBSCRIPTION_TYPE, name: subscription, parent: null, normalised: subscriptionId(subscription) });
  }

  const scoped = (segments[2] ?? '').toLowerCase() === 'resourcegroups';
  const resourceGroup = scoped ? (segments[3] ?? '').toLowerCase() : null;
  if (scoped && resourceGroup === '') return undefined;

  // /subscriptions/<sub>/resourceGroups/<rg>
  if (scoped && segments.length === 4 && resourceGroup !== null) {
    return Object.freeze({
      subscription,
      resourceGroup,
      type: RESOURCE_GROUP_TYPE,
      name: segments[3] ?? '',
      parent: subscriptionId(subscription),
      normalised: resourceGroupId(subscription, resourceGroup),
    });
  }

  const rest = segments.slice(scoped ? 4 : 2);
  if ((rest[0] ?? '').toLowerCase() !== 'providers') return undefined;
  const namespace = rest[1];
  const pairs = rest.slice(2);
  // Everything after the namespace must be whole `<type>/<name>` pairs.
  if (namespace === undefined || pairs.length < 2 || pairs.length % 2 !== 0) return undefined;

  const typeSegments = pairs.filter((_, index) => index % 2 === 0);
  const name = pairs[pairs.length - 1] ?? '';
  const type = `${namespace}/${typeSegments.join('/')}`.toLowerCase();
  const scopeId = scoped && resourceGroup !== null ? resourceGroupId(subscription, resourceGroup) : subscriptionId(subscription);
  const providerPath = `${scopeId}/providers/${namespace}/${pairs.join('/')}`.toLowerCase();
  // Drop the last `<type>/<name>` pair to reach the parent; a top-level resource
  // falls back to its resource group (or the subscription when it has none).
  const parent = pairs.length === 2 ? scopeId : providerPath.split('/').slice(0, -2).join('/');

  return Object.freeze({ subscription, resourceGroup, type, name, parent, normalised: providerPath });
};
