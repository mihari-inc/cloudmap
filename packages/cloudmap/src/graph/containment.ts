// SPDX-License-Identifier: MIT

/**
 * Containment: derives the single-parent tree (`parentId`) of a resource set.
 *
 * Every provider has an ordered chain of container levels (outermost first).
 * A resource may only be parented by a resource on a *shallower* level (the
 * one exception is a nestable kind — `folder` — under another folder), so the
 * result is always a forest; a final pass breaks any cycle that hints could
 * still introduce among nestable resources (cut at the smallest id).
 *
 * Candidate parents are gathered from, in order of precedence for ties:
 * the producer's `parentId` hint, `contains` edges (parent → child),
 * `placement.subnetId` / `placement.networkId`, `member_of` edges (child → group),
 * then structural facts: the ARM-id prefix (Azure), the region resource of
 * `scope.region` (`global` when absent) and the scope root (`scope.account`).
 * Among legal candidates the deepest level wins.
 *
 * AN AVAILABILITY ZONE IS NEVER THE PARENT OF AN OBSERVED RESOURCE. No collector and
 * no IaC importer emits the `availability_zone` kind — a discovered zone is a FACT ABOUT
 * PLACEMENT, `placement.zone`, which the layout renders as a band under a container's
 * children (`../layout/bands.ts`). That is why the level below is unreachable from
 * anything an agent pushed, and why `containmentRank` orders every discovered resource
 * exactly as it did before the level existed.
 *
 * The kind IS on the aws/azure/gcp chains all the same, between the region and the
 * network, because a BLUEPRINT is a different document: a statement of intent rather
 * than an observation. An architect deciding a multi-AZ layout draws the zone boundary
 * BEFORE any resource exists to be placed in one, so there the zone is a box the author
 * owns and the chain must admit it as a parent (`web/…/infrastructure/BUILDER.md`,
 * decision 1). The two readings coexist because the two populations never meet: only a
 * hand-drawn resource can carry the kind. Kubernetes has no zone level in this model
 * (a cluster is the scope root and zones are node labels), and the terraform chain is
 * empty, so neither gained one.
 *
 * THE KIND-ONLY PROJECTION. `isLegalParent` answers about two `Resource`s; a palette
 * entry in the builder is a KIND and has no resource yet, so the same rule is exported
 * a second time over kinds alone — {@link canContainKind}, {@link legalParentKinds},
 * {@link containmentLevelOf}. One table, two shapes; there is no second rule anywhere.
 * Its three clauses:
 *
 *   - a parent must sit on a SHALLOWER level than its child (`region` holds `network`);
 *   - equal levels are refused unless the level is `nestable` (`folder` in `folder` yes,
 *     `region` in `region` no);
 *   - A KIND ON NO LEVEL IS A LEAF. `instance` and `security_group` name no level in any
 *     chain, and that is a statement about both directions: a leaf may be dropped into
 *     the innermost container that will hold it — every levelled kind qualifies — and a
 *     leaf CONTAINS NOTHING, so it is never a legal parent. Treating "no level" as
 *     "level ∞" gives exactly those two answers, which is how `isLegalParent` has always
 *     read it for children.
 *
 * A provider whose chain is EMPTY (`terraform`) states no containment at all, so the
 * projection refuses nothing there: an absent table is not evidence of illegality.
 * `legalParentKinds` is correspondingly empty for it — it enumerates the kinds the chain
 * NAMES, and that provider names none.
 */
import type { Confidence, Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import type { ProviderId, Resource } from '../model/resource.js';
import { typeKeyOf } from '../model/ids.js';
import { normaliseType } from '../registry/core.js';

/** `id → parentId | null`, one entry per input resource, in input order. */
export type ContainmentMap = ReadonlyMap<string, string | null>;

/** One level of a provider chain: matched by `typeKey` first, then by `kind`. */
export interface ChainLevel {
  readonly kinds?: readonly string[];
  readonly types?: readonly string[];
  /** The level that represents `scope.account` (account, subscription, project, cluster). */
  readonly scopeRoot?: true;
  /** The level that represents `scope.region` (`global` pseudo-region when absent). */
  readonly region?: true;
  /** Resources on this level may nest under another resource of the same level (folders). */
  readonly nestable?: true;
}

const level = (spec: ChainLevel): ChainLevel => Object.freeze({ ...spec });
const chain = (levels: readonly ChainLevel[]): readonly ChainLevel[] => Object.freeze(levels.map(level));

/** Per-provider container levels, outermost first. Resources on no level are leaves. */
export const CONTAINMENT_CHAINS: Readonly<Record<ProviderId, readonly ChainLevel[]>> = Object.freeze({
  aws: chain([
    { kinds: ['organization'] },
    { kinds: ['folder'], nestable: true },
    { kinds: ['account'], scopeRoot: true },
    { kinds: ['region'], types: ['cm::Region'], region: true },
    { kinds: ['availability_zone'] },
    { kinds: ['network'] },
    { kinds: ['subnet'] },
    { kinds: ['container_cluster'] },
    { kinds: ['k8s_workload', 'node_pool'] },
    { kinds: ['k8s_pod'] },
  ]),
  kubernetes: chain([
    { kinds: ['container_cluster'], types: ['cm::Cluster'], scopeRoot: true },
    { kinds: ['k8s_namespace'] },
    { kinds: ['k8s_workload'], types: ['apps/Deployment', 'apps/StatefulSet', 'apps/DaemonSet', 'batch/CronJob'] },
    { types: ['apps/ReplicaSet', 'batch/Job', 'core/ReplicationController'] },
    { kinds: ['k8s_pod'] },
    { kinds: ['container'], types: ['cm::Container'] },
  ]),
  azure: chain([
    { kinds: ['organization'], types: ['microsoft.resources/tenants'] },
    { kinds: ['account'], types: ['microsoft.resources/subscriptions'], scopeRoot: true },
    { kinds: ['resource_group'], types: ['microsoft.resources/subscriptions/resourcegroups', 'microsoft.resources/resourcegroups'] },
    { kinds: ['availability_zone'] },
    { kinds: ['network'], types: ['microsoft.network/virtualnetworks'] },
    { kinds: ['subnet'], types: ['microsoft.network/virtualnetworks/subnets'] },
    { kinds: ['container_cluster'], types: ['microsoft.containerservice/managedclusters'] },
    { kinds: ['node_pool'], types: ['microsoft.containerservice/managedclusters/agentpools'] },
  ]),
  gcp: chain([
    { kinds: ['organization'], types: ['cloudresourcemanager.googleapis.com/Organization'] },
    { kinds: ['folder'], types: ['cloudresourcemanager.googleapis.com/Folder'], nestable: true },
    { kinds: ['account'], types: ['cloudresourcemanager.googleapis.com/Project'], scopeRoot: true },
    { kinds: ['availability_zone'] },
    { kinds: ['network'], types: ['compute.googleapis.com/Network'] },
    { kinds: ['subnet'], types: ['compute.googleapis.com/Subnetwork'] },
    { kinds: ['container_cluster'], types: ['container.googleapis.com/Cluster'] },
    { kinds: ['node_pool'], types: ['container.googleapis.com/NodePool'] },
  ]),
  terraform: chain([]),
});

/** Providers whose `nativeId` is a path where a parent's id is a prefix of its children's. */
const PATH_PREFIX_PROVIDERS: ReadonlySet<ProviderId> = new Set(['azure']);

const GLOBAL_REGION = 'global';

const levelIndex = (resource: Resource): number => {
  const levels = CONTAINMENT_CHAINS[resource.provider];
  const typeKey = typeKeyOf(resource.provider, normaliseType(resource.provider, resource.type));
  const byType = levels.findIndex((l) => l.types?.includes(typeKey) ?? false);
  return byType >= 0 ? byType : levels.findIndex((l) => l.kinds?.includes(resource.kind) ?? false);
};

/** Depth of a resource in its provider chain (0 = outermost); `undefined` for leaves. */
export const containmentRank = (resource: Resource): number | undefined => {
  const index = levelIndex(resource);
  return index >= 0 ? index : undefined;
};

/** The chain level a resource sits on (matched by `typeKey` first, then by `kind`); `undefined` for leaves. */
export const levelOf = (resource: Resource): ChainLevel | undefined => {
  const index = levelIndex(resource);
  return index >= 0 ? CONTAINMENT_CHAINS[resource.provider][index] : undefined;
};

/** Level index of a KIND in a provider chain, ignoring `types` (a palette entry has no provider type); `undefined` for a leaf. */
export const containmentLevelOf = (provider: ProviderId, kind: string): number | undefined => {
  const index = CONTAINMENT_CHAINS[provider].findIndex((l) => l.kinds?.includes(kind) ?? false);
  return index >= 0 ? index : undefined;
};

/**
 * Whether `parentKind` may hold `childKind` under this provider's chain — the kind-only
 * projection of {@link isLegalParent}, for callers holding a palette entry rather than a
 * `Resource`. See the module header for the three clauses and for why an empty chain
 * (`terraform`) refuses nothing.
 */
export const canContainKind = (provider: ProviderId, parentKind: string, childKind: string): boolean => {
  const levels = CONTAINMENT_CHAINS[provider];
  if (levels.length === 0) return true;
  const parentLevel = containmentLevelOf(provider, parentKind);
  if (parentLevel === undefined) return false;
  const childLevel = containmentLevelOf(provider, childKind);
  if (childLevel === undefined) return true;
  if (parentLevel < childLevel) return true;
  return parentLevel === childLevel && levels[parentLevel]?.nestable === true;
};

/**
 * Every kind this provider's chain NAMES that may hold `childKind`, outermost first and
 * in chain order. Empty for a chain that names no container — which is not the same
 * claim as {@link canContainKind} returning `false`; see the module header.
 */
export const legalParentKinds = (provider: ProviderId, childKind: string): readonly string[] =>
  Object.freeze(CONTAINMENT_CHAINS[provider].flatMap((l) => l.kinds ?? []).filter((kind) => canContainKind(provider, kind, childKind)));

const regionKey = (resource: Resource): string => resource.scope.region ?? GLOBAL_REGION;

interface Context {
  readonly byId: ReadonlyMap<string, Resource>;
  /** Ranked (container-capable) resources per provider, in input order. */
  readonly containers: ReadonlyMap<ProviderId, readonly Resource[]>;
  readonly containsParents: ReadonlyMap<string, readonly string[]>;
  readonly memberOfGroups: ReadonlyMap<string, readonly string[]>;
}

const groupEdges = (relationships: readonly Relationship[], type: string, keyOf: (r: Relationship) => string, valueOf: (r: Relationship) => string) => {
  const rows = relationships.filter((r) => r.type === type);
  const keys = [...new Set(rows.map(keyOf))];
  return new Map(keys.map((k) => [k, rows.filter((r) => keyOf(r) === k).map(valueOf).sort()]));
};

const buildContext = (resources: readonly Resource[], relationships: readonly Relationship[]): Context => {
  const ranked = resources.filter((r) => containmentRank(r) !== undefined);
  const providers = [...new Set(ranked.map((r) => r.provider))];
  return {
    byId: new Map(resources.map((r) => [r.id, r])),
    containers: new Map(providers.map((p) => [p, ranked.filter((r) => r.provider === p)])),
    containsParents: groupEdges(relationships, 'contains', (r) => r.to, (r) => r.from),
    memberOfGroups: groupEdges(relationships, 'member_of', (r) => r.from, (r) => r.to),
  };
};

const isPathParent = (candidate: Resource, child: Resource): boolean =>
  PATH_PREFIX_PROVIDERS.has(child.provider) && child.nativeId.startsWith(`${candidate.nativeId}/`);

const isRegionOf = (candidate: Resource, child: Resource): boolean =>
  levelOf(candidate)?.region === true && candidate.scope.account === child.scope.account && regionKey(candidate) === regionKey(child);

const isScopeRootOf = (candidate: Resource, child: Resource): boolean =>
  levelOf(candidate)?.scopeRoot === true && candidate.scope.account === child.scope.account;

/** Fact-derived candidates: path prefix, then the region resource, then the scope root. */
const factCandidates = (ctx: Context, child: Resource): readonly string[] => {
  const containers = ctx.containers.get(child.provider) ?? [];
  const pick = (test: (candidate: Resource, child: Resource) => boolean): string[] =>
    containers
      .filter((c) => test(c, child))
      .map((c) => c.id)
      .sort();
  return [...pick(isPathParent), ...pick(isRegionOf), ...pick(isScopeRootOf)];
};

/** Candidate parent ids in precedence order (duplicates allowed; the first legal max wins). */
const candidatesFor = (ctx: Context, child: Resource): readonly string[] => [
  ...(child.parentId === null ? [] : [child.parentId]),
  ...(ctx.containsParents.get(child.id) ?? []),
  ...(child.placement?.subnetId === undefined ? [] : [child.placement.subnetId]),
  ...(child.placement?.networkId === undefined ? [] : [child.placement.networkId]),
  ...(ctx.memberOfGroups.get(child.id) ?? []),
  ...factCandidates(ctx, child),
];

/**
 * Whether `candidate` may be the parent of `child`: same provider, a level, and the
 * depth rule of the module header. The resource-level authority; {@link canContainKind}
 * is the same rule read off kinds alone.
 */
export const isLegalParent = (candidate: Resource, child: Resource): boolean => {
  if (candidate.id === child.id || candidate.provider !== child.provider) return false;
  const parentRank = containmentRank(candidate);
  if (parentRank === undefined) return false;
  const childRank = containmentRank(child) ?? Number.POSITIVE_INFINITY;
  if (parentRank < childRank) return true;
  return parentRank === childRank && levelOf(child)?.nestable === true;
};

const chooseParent = (ctx: Context, child: Resource): string | null => {
  const legal = candidatesFor(ctx, child)
    .map((id) => ctx.byId.get(id))
    .filter((c): c is Resource => c !== undefined && isLegalParent(c, child));
  const deepest = legal.reduce<number>((max, c) => Math.max(max, containmentRank(c) ?? -1), -1);
  return legal.find((c) => containmentRank(c) === deepest)?.id ?? null;
};

/** Cuts every cycle at its smallest id; only nestable kinds can produce one. */
const breakCycles = (parents: ReadonlyMap<string, string | null>): ContainmentMap => {
  const result = new Map(parents);
  const safe = new Set<string>();
  for (const start of [...result.keys()].sort()) {
    const path: string[] = [];
    let cursor: string | null = start;
    while (cursor !== null && !safe.has(cursor)) {
      const at = path.indexOf(cursor);
      if (at >= 0) {
        result.set([...path.slice(at)].sort()[0] ?? cursor, null);
        break;
      }
      path.push(cursor);
      cursor = result.get(cursor) ?? null;
    }
    for (const id of path) safe.add(id);
  }
  return result;
};

/**
 * Derives `parentId` for every resource. Inputs are never modified; the result
 * has one entry per resource in input order, `null` for roots.
 */
export const buildContainment = (resources: readonly Resource[], relationships: readonly Relationship[] = []): ContainmentMap => {
  const ctx = buildContext(resources, relationships);
  return breakCycles(new Map(resources.map((r) => [r.id, chooseParent(ctx, r)])));
};

/** Returns new resource objects carrying the parents of `map` (resources absent from the map are returned as-is). */
export const applyContainment = (resources: readonly Resource[], map: ContainmentMap): Resource[] =>
  resources.map((r) => (map.has(r.id) ? { ...r, parentId: map.get(r.id) ?? null } : r));

/** Options of {@link containsEdges}. */
export interface ContainsEdgesOptions {
  /** Confidence stamped on every edge (default `authoritative`; use `declared` for IaC snapshots). */
  readonly confidence?: Confidence;
}

/** Flat `contains|parent|child` edges derived from a containment map, for consumers that want an edge list. */
export const containsEdges = (resources: readonly Resource[], map: ContainmentMap, options: ContainsEdgesOptions = {}): Relationship[] =>
  resources.flatMap((r) => {
    const parentId = map.get(r.id) ?? null;
    if (parentId === null) return [];
    return [
      {
        key: relationshipKey('contains', parentId, r.id),
        type: 'contains',
        from: parentId,
        to: r.id,
        confidence: options.confidence ?? 'authoritative',
        source: r.provenance.source,
      },
    ];
  });
