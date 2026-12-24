// SPDX-License-Identifier: MIT

/**
 * Group By key resolution: what value one resource has for one grouping key.
 *
 * A key resolves either through the containment tree (`vpc`, `subnet`,
 * `namespace`, …), through the resource's own scope (`account`, `region`,
 * `zone`), through a tag (`tag:<k>`, and any unknown key, which is treated as a
 * tag name), or through a *membership* relation (`security_group`,
 * `network_acl`) — the only case that can yield several values, and therefore
 * several drawings of one resource.
 */
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import { TAG_FIELD_PREFIX } from '../filter/grammar.js';

/** One resolved group value: the id it groups under and the label to draw. */
export interface GroupValue {
  readonly id: string;
  readonly label: string;
}

/** What {@link resolveGroupValues} needs to walk the tree and the memberships. */
export interface GroupContext {
  readonly byId: ReadonlyMap<string, Resource>;
  readonly parentOf: ReadonlyMap<string, string | null>;
  /** `resourceId → group resource ids`, from `secured_by` / `member_of` edges. */
  readonly memberships: ReadonlyMap<string, readonly string[]>;
  /** `<key>=<scope value>` → the resource that *is* that scope, when the estate holds one. */
  readonly scopeOwners: ReadonlyMap<string, string>;
}

/** The three scope keys, and the resource kind that stands for each of them. */
const SCOPE_KEYS: readonly string[] = Object.freeze(['account', 'region', 'zone']);

/** Key of the {@link GroupContext.scopeOwners} index. */
const scopeOwnerKey = (key: string, value: string): string => `${key}=${value}`;

/**
 * `account`/`region`/`zone` resolve to a plain string, but an estate usually also
 * holds the resource that string names - the region `eu-west-1` sits in the tree
 * as a `region` node. Indexing them lets Group By reuse that node as the group
 * container instead of drawing a second frame with the same title around it.
 */
export const buildScopeOwners = (resources: readonly Resource[]): ReadonlyMap<string, string> => {
  const owners = new Map<string, string>();
  for (const resource of [...resources].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!SCOPE_KEYS.includes(resource.kind)) continue;
    const value = rawScopeValue(resource.kind, resource);
    if (value === undefined) continue;
    const key = scopeOwnerKey(resource.kind, value);
    if (!owners.has(key)) owners.set(key, resource.id);
  }
  return owners;
};

/** Keys resolved by walking up the containment tree to a container of that kind. */
const ANCESTOR_KINDS: Readonly<Record<string, string>> = Object.freeze({
  vpc: 'network',
  network: 'network',
  subnet: 'subnet',
  namespace: 'k8s_namespace',
  resource_group: 'resource_group',
  folder: 'folder',
  project: 'account',
  cluster: 'container_cluster',
});

/** Keys resolved from membership edges; these may produce several values. */
const MEMBERSHIP_KINDS: Readonly<Record<string, string>> = Object.freeze({
  security_group: 'security_group',
  network_acl: 'network_acl',
});

/** Builds the membership index once: `child → sorted group ids`. */
export const buildMemberships = (relationships: readonly Relationship[]): ReadonlyMap<string, readonly string[]> => {
  const rows = relationships.filter((r) => r.type === 'secured_by' || r.type === 'member_of');
  const index = new Map<string, string[]>();
  for (const row of rows) index.set(row.from, [...(index.get(row.from) ?? []), row.to]);
  return new Map([...index].map(([id, groups]) => [id, [...new Set(groups)].sort()]));
};

const ancestorOfKind = (ctx: GroupContext, resource: Resource, kind: string): Resource | undefined => {
  const seen = new Set<string>();
  let cursor: Resource | undefined = resource;
  while (cursor !== undefined && !seen.has(cursor.id)) {
    if (cursor.kind === kind && cursor.id !== resource.id) return cursor;
    seen.add(cursor.id);
    const parentId: string | null = ctx.parentOf.get(cursor.id) ?? null;
    cursor = parentId === null ? undefined : ctx.byId.get(parentId);
  }
  return undefined;
};

const valueOfResource = (resource: Resource): GroupValue => ({ id: resource.id, label: resource.name });

const rawScopeValue = (key: string, resource: Resource): string | undefined =>
  key === 'account'
    ? resource.scope.account
    : key === 'region'
      ? (resource.scope.region ?? 'global')
      : key === 'zone'
        ? (resource.placement?.zone ?? resource.scope.zone)
        : undefined;

const scopeValue = (ctx: GroupContext, key: string, resource: Resource): GroupValue | undefined => {
  const raw = rawScopeValue(key, resource);
  if (raw === undefined) return undefined;
  const owner = ctx.scopeOwners.get(scopeOwnerKey(key, raw));
  const owned = owner === undefined ? undefined : ctx.byId.get(owner);
  return owned === undefined ? { id: raw, label: raw } : valueOfResource(owned);
};

const placementValue = (ctx: GroupContext, key: string, resource: Resource): GroupValue | undefined => {
  const direct = key === 'subnet' ? resource.placement?.subnetId : key === 'vpc' || key === 'network' ? resource.placement?.networkId : undefined;
  const referenced = direct === undefined ? undefined : ctx.byId.get(direct);
  return referenced === undefined ? undefined : valueOfResource(referenced);
};

/**
 * Documented keys carried by a tag whose name is not the key's own. `module` is
 * the Terraform module path, which the importer writes as a `tf.module` tag: the
 * key was documented but resolved to a tag literally named `module`, so it found
 * nothing and every `--groupBy module` render came out ungrouped.
 */
const TAG_ALIASES: Readonly<Record<string, string>> = Object.freeze({ module: 'tf.module' });

const tagValue = (key: string, resource: Resource): GroupValue | undefined => {
  const name = key.startsWith(TAG_FIELD_PREFIX) ? key.slice(TAG_FIELD_PREFIX.length) : (TAG_ALIASES[key] ?? key);
  const raw = resource.tags[name];
  return raw === undefined ? undefined : { id: raw, label: raw };
};

/**
 * Every value `resource` has for `key`. Empty when the key does not apply — the
 * caller then leaves the resource where the tree put it. More than one value only
 * happens for membership keys, and yields one drawing of the resource per value.
 */
export const resolveGroupValues = (ctx: GroupContext, key: string, resource: Resource): readonly GroupValue[] => {
  const membershipKind = MEMBERSHIP_KINDS[key];
  if (membershipKind !== undefined) {
    return (ctx.memberships.get(resource.id) ?? [])
      .map((id) => ctx.byId.get(id))
      .filter((r): r is Resource => r !== undefined && r.kind === membershipKind)
      .map(valueOfResource);
  }
  const scoped = scopeValue(ctx, key, resource);
  if (scoped !== undefined) return [scoped];
  const placed = placementValue(ctx, key, resource);
  if (placed !== undefined) return [placed];
  const ancestorKind = ANCESTOR_KINDS[key];
  const ancestor = ancestorKind === undefined ? undefined : ancestorOfKind(ctx, resource, ancestorKind);
  if (ancestor !== undefined) return [valueOfResource(ancestor)];
  const tagged = tagValue(key, resource);
  return tagged === undefined ? [] : [tagged];
};

/** `true` when the key groups through a membership relation (multi-membership). */
export const isMembershipKey = (key: string): boolean => MEMBERSHIP_KINDS[key] !== undefined;

/** The scene `kind` given to a virtual container built for `key`. */
export const groupKindOf = (key: string): string => (key.startsWith(TAG_FIELD_PREFIX) ? 'group' : key);
