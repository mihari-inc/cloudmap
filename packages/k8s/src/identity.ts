// SPDX-License-Identifier: MIT

/**
 * Cluster identity.
 *
 * A cluster name is not stable — it is a flag on a kubeconfig, a Helm value, a
 * label someone renames — so the identity of a cluster is the **UID of its
 * `kube-system` namespace** (03-ARCHITECTURE.md §4): created with the cluster,
 * never reused, readable with the same list permission everything else needs.
 * It becomes `Scope.account`, the `externalId` of the pushed `ScopeRef` and the
 * account segment of every resource id, so two pushes of the same cluster
 * converge even when the operator renamed it in between.
 *
 * The cloud, platform, region and version are cosmetic labels read from the
 * nodes: `spec.providerID` says which cloud (and therefore which managed
 * offering the cluster most likely is), the well-known topology labels say
 * where, and `status.nodeInfo.kubeletVersion` says which version.
 */
import { CloudmapError } from '@mihari/cloudmap';
import type { ScopeRef } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import { kubeType } from './api-types.js';
import { asString, compact, recordAt, stringAt } from './json.js';
import type { ProviderCloud } from './provider-id.js';
import { parseProviderId, regionOfZone } from './provider-id.js';

/** Raised when the object set carries no `kube-system` namespace to take the identity from. */
export const E_CLUSTER_IDENTITY = 'E_K8S_CLUSTER_IDENTITY';

/** The namespace whose UID identifies a cluster. */
export const IDENTITY_NAMESPACE = 'kube-system';

/** Cosmetic platform label per cloud; a cluster on no known cloud is plain `kubernetes`. */
const PLATFORMS: Readonly<Record<ProviderCloud, string>> = Object.freeze({
  aws: 'eks',
  gcp: 'gke',
  azure: 'aks',
  unknown: 'kubernetes',
});

/** Who the cluster is. `uid` is the only stable member; the rest are labels. */
export interface ClusterIdentity {
  /** UID of the `kube-system` namespace. */
  readonly uid: string;
  /** Display name; operator-supplied, never used for identity. */
  readonly name: string;
  /** `eks` / `gke` / `aks` / `kubernetes`, guessed from the nodes' `providerID`. */
  readonly platform: string;
  readonly cloud?: ProviderCloud;
  readonly region?: string;
  /** `kubeletVersion` of the first node that reports one. */
  readonly version?: string;
}

/** Options of {@link clusterIdentity}. */
export interface ClusterIdentityOptions {
  /** Display name of the cluster (a CLI flag or a chart value); defaults to `kubernetes`. */
  readonly name?: string;
}

/** Well-known topology labels every managed cloud sets on its nodes. */
export const REGION_LABEL = 'topology.kubernetes.io/region';
export const ZONE_LABEL = 'topology.kubernetes.io/zone';

const isKind = (object: KubeObject, type: string): boolean => kubeType(object) === type;

/** A label value; label keys contain dots, so they are read from the map, never through a dotted path. */
export const labelOf = (object: KubeObject, label: string): string | undefined =>
  asString(recordAt(object, 'metadata.labels')?.[label]);

const regionOf = (node: KubeObject): string | undefined => {
  const labelled = labelOf(node, REGION_LABEL);
  if (labelled !== undefined) return labelled;
  const zone = labelOf(node, ZONE_LABEL);
  const fromZone = zone === undefined ? undefined : regionOfZone(zone);
  return fromZone ?? parseProviderId(stringAt(node, 'spec.providerID') ?? '')?.region;
};

const firstDefined = <T>(values: readonly (T | undefined)[]): T | undefined => values.find((value) => value !== undefined);

/**
 * Derives the identity of the cluster from a set of API objects.
 *
 * @param objects - any object set that contains the `kube-system` namespace; nodes make the labels richer.
 * @param options - display name of the cluster.
 * @returns the identity; `uid` is the `kube-system` UID.
 * @throws CloudmapError `E_K8S_CLUSTER_IDENTITY` when no `kube-system` namespace is present.
 */
export const clusterIdentity = (objects: readonly KubeObject[], options: ClusterIdentityOptions = {}): ClusterIdentity => {
  const uid = objects.find((object) => isKind(object, 'v1/Namespace') && object.metadata?.name === IDENTITY_NAMESPACE)?.metadata?.uid;
  if (uid === undefined || uid === '') {
    throw new CloudmapError(
      E_CLUSTER_IDENTITY,
      `${E_CLUSTER_IDENTITY}: the ${IDENTITY_NAMESPACE} namespace carries the cluster identity and is missing from the object set`,
    );
  }
  const nodes = objects.filter((object) => isKind(object, 'v1/Node'));
  const cloud = firstDefined(nodes.map((node) => parseProviderId(stringAt(node, 'spec.providerID') ?? '')?.cloud));
  return compact<ClusterIdentity>({
    uid,
    name: options.name ?? 'kubernetes',
    platform: PLATFORMS[cloud ?? 'unknown'],
    cloud,
    region: firstDefined(nodes.map(regionOf)),
    version: firstDefined(nodes.map((node) => stringAt(node, 'status.nodeInfo.kubeletVersion'))),
  });
};

/**
 * The `ScopeRef` the wire envelope carries for this cluster.
 *
 * @param identity - the cluster identity.
 * @returns a `ScopeRef` whose `externalId` is the `kube-system` UID.
 */
export const clusterScopeRef = (identity: ClusterIdentity): ScopeRef =>
  compact<ScopeRef>({
    provider: 'kubernetes',
    externalId: identity.uid,
    name: identity.name,
    platform: identity.platform,
    region: identity.region,
  });
