// SPDX-License-Identifier: MIT

/**
 * Normalisation: a pruned API object becomes one or more `Resource` rows.
 *
 * Identity follows the engine recipe unchanged — `resourceId(provider, typeKey,
 * account, nativeId)` with `account` = the cluster UID and `nativeId` =
 * `metadata.uid` — so a resource keeps its id across renames, restarts and
 * API-version promotions (`typeKey` drops the version). The `type` stays
 * verbatim (`apps/v1/Deployment`), the kind, category, service and icon come
 * from the engine's registry, and `resolveType` never throws: an unregistered
 * kind becomes `kind: 'unknown'` and is emitted like any other.
 *
 * `parentId` here is only the *hint* of the containment pass: the namespace of
 * a namespaced object, the cluster of a cluster-scoped one, the pod of a
 * container. `buildContainment` in the core resolves the real tree from these
 * hints plus the `member_of` edges, which is what lets a pod land under its
 * ReplicaSet and the ReplicaSet under its Deployment.
 */
import { buildUrn, rawHash, resolveType, resourceId, scrubRaw } from '@mihari/cloudmap';
import type { Resource, Scope } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import { kubeType, localNameOf, uidOf } from './api-types.js';
import { containerFacts, factsFor } from './facts.js';
import type { KindFacts, ZoneLookup } from './facts-types.js';
import { ZONE_LABEL, labelOf } from './identity.js';
import type { ClusterIdentity } from './identity.js';
import { compact, recordsAt, stringAt, stringMap } from './json.js';

/** Synthetic type of the cluster node itself. */
export const CLUSTER_TYPE = 'cm::Cluster';

/** Synthetic type of one container of a pod. */
export const CONTAINER_TYPE = 'cm::Container';

/** Types that carry edges only and are never a node of the graph (05-TECH-DOC.md §6.4). */
export const EDGE_ONLY_TYPE_KEYS: ReadonlySet<string> = Object.freeze(new Set(['discovery.k8s.io/EndpointSlice', 'core/Endpoints']));

/** What normalisation needs besides the object itself. */
export interface NormalizeContext extends ZoneLookup {
  readonly cluster: ClusterIdentity;
  /** ISO-8601 instant stamped on every row of this batch. */
  readonly observedAt: string;
  /** Resource id of every namespace, by namespace name — the parent hint of namespaced objects. */
  readonly namespaceIds: ReadonlyMap<string, string>;
}

/**
 * Builds the context: the zone of every node and the resource id of every namespace.
 *
 * @param cluster - the cluster identity.
 * @param objects - the pruned objects of the batch.
 * @param observedAt - the instant stamped on every row.
 * @returns a context; the inputs are not retained beyond the two lookup maps.
 */
export const newNormalizeContext = async (
  cluster: ClusterIdentity,
  objects: readonly KubeObject[],
  observedAt: string,
): Promise<NormalizeContext> => {
  const nodes = objects.filter((object) => kubeType(object) === 'v1/Node');
  const namespaces = objects.filter((object) => kubeType(object) === 'v1/Namespace');
  const zones = nodes.flatMap((node) => {
    const name = node.metadata?.name;
    const zone = labelOf(node, ZONE_LABEL);
    return name === undefined || zone === undefined ? [] : [[name, zone] as const];
  });
  const ids = await Promise.all(
    namespaces.map(async (namespace) => [namespace.metadata?.name ?? '', await idOf('v1/Namespace', uidOf(namespace) ?? '', cluster)] as const),
  );
  return { cluster, observedAt, zoneByNode: new Map(zones), namespaceIds: new Map(ids) };
};

/** The engine resource id of a `(type, nativeId)` pair inside a cluster. */
export const idOf = async (type: string, nativeId: string, cluster: ClusterIdentity): Promise<string> =>
  resourceId('kubernetes', resolveType('kubernetes', type).typeKey, cluster.uid, nativeId);

interface RowSpec {
  readonly type: string;
  readonly nativeId: string;
  /** Provider-local identifier: `namespace/name`, `name`, or `namespace/pod/container`. */
  readonly local: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly tags: Readonly<Record<string, string>>;
  readonly createdAt?: string;
  readonly raw: unknown;
  readonly facts: KindFacts;
}

const emptied = <T extends object>(value: T | undefined): T | undefined =>
  value === undefined || Object.keys(value).length === 0 ? undefined : value;

const row = async (spec: RowSpec, context: NormalizeContext): Promise<Resource> => {
  const resolved = resolveType('kubernetes', spec.type);
  const cluster = context.cluster;
  const scrubbed = scrubRaw(spec.raw, { provider: 'kubernetes', type: spec.type });
  return compact<Resource>({
    id: await idOf(spec.type, spec.nativeId, cluster),
    urn: buildUrn({ provider: 'kubernetes', account: cluster.uid, type: spec.type, local: spec.local }),
    nativeId: spec.nativeId,
    akas: [...spec.facts.akas],
    provider: 'kubernetes',
    type: spec.type,
    kind: resolved.kind,
    category: resolved.category,
    service: resolved.service,
    name: spec.name,
    scope: compact<Scope>({ provider: 'kubernetes', account: cluster.uid, zone: spec.facts.zone }),
    parentId: spec.parentId,
    state: spec.facts.state,
    stateRaw: spec.facts.stateRaw,
    tags: spec.tags,
    createdAt: spec.createdAt,
    network: spec.facts.network,
    exposure: spec.facts.exposure,
    size: emptied(spec.facts.size),
    raw: scrubbed.raw,
    rawHash: await rawHash(scrubbed.raw),
    provenance: { source: 'k8s-api', observedAt: context.observedAt },
  });
};

/**
 * The cluster itself, the root of the containment tree and the scope of every
 * other row.
 *
 * @param context - the normalisation context.
 * @returns the `cm::Cluster` resource.
 */
export const clusterResource = async (context: NormalizeContext): Promise<Resource> => {
  const cluster = context.cluster;
  return row(
    {
      type: CLUSTER_TYPE,
      nativeId: cluster.uid,
      local: cluster.name,
      name: cluster.name,
      parentId: null,
      tags: {},
      // The name is a setting of the agent, not a field of the API: in the record, a renamed cluster is a changed one.
      raw: compact<Record<string, unknown>>({ name: cluster.name, version: cluster.version, platform: cluster.platform, region: cluster.region }),
      facts: { state: 'running', exposure: 'none', akas: [] },
    },
    context,
  );
};

const parentHint = (object: KubeObject, context: NormalizeContext): string | null => {
  const namespace = object.metadata?.namespace;
  if (namespace === undefined || namespace === '') return null;
  return context.namespaceIds.get(namespace) ?? null;
};

const containerRows = async (pod: KubeObject, podId: string, context: NormalizeContext): Promise<readonly Resource[]> => {
  const statuses = recordsAt(pod, 'status.containerStatuses');
  const podUid = uidOf(pod) ?? '';
  return Promise.all(
    recordsAt(pod, 'spec.containers').map(async (container) => {
      const name = stringAt(container, 'name') ?? '';
      const status = statuses.find((entry) => entry['name'] === name);
      return row(
        {
          type: CONTAINER_TYPE,
          nativeId: `${podUid}/${name}`,
          local: `${localNameOf(pod)}/${name}`,
          name,
          parentId: podId,
          tags: {},
          raw: compact<Record<string, unknown>>({
            image: stringAt(container, 'image'),
            imageID: stringAt(status, 'imageID'),
            ports: container['ports'],
          }),
          facts: containerFacts(container, status),
        },
        context,
      );
    }),
  );
};

/**
 * Normalises one pruned object.
 *
 * @param object - the object as `pruneObject` left it.
 * @param context - the normalisation context.
 * @returns the rows it produces: none for an edge-only kind, a pod plus its containers, one row otherwise.
 */
export const normalizeObject = async (object: KubeObject, context: NormalizeContext): Promise<readonly Resource[]> => {
  const type = kubeType(object);
  const nativeId = uidOf(object);
  if (type === undefined || nativeId === undefined) return [];
  const resolved = resolveType('kubernetes', type);
  if (EDGE_ONLY_TYPE_KEYS.has(resolved.typeKey)) return [];
  const resource = await row(
    compact<RowSpec>({
      type,
      nativeId,
      local: localNameOf(object),
      name: object.metadata?.name ?? '',
      parentId: parentHint(object, context),
      tags: stringMap(object.metadata?.labels),
      createdAt: object.metadata?.creationTimestamp,
      raw: object,
      facts: factsFor(resolved.typeKey, object, context, resolved.known),
    }),
    context,
  );
  return resolved.typeKey === 'core/Pod' ? [resource, ...(await containerRows(object, resource.id, context))] : [resource];
};
