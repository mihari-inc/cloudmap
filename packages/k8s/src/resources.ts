// SPDX-License-Identifier: MIT

/**
 * The resources this collector watches — the whole of it, in one table.
 *
 * It is the single source of three things that must agree: the informers the
 * collector opens, the API paths an adapter builds, and the rules of the
 * ClusterRole (`policy.ts` proves the third against the first). Secrets and
 * ConfigMaps are absent by construction: there is no row for them here, no
 * verb for them in the ClusterRole, and no code path that reads them.
 */

/** One watched resource. */
export interface WatchedResource {
  /** API group; the empty string is the core group. */
  readonly group: string;
  readonly version: string;
  /** Lower-case plural, as RBAC and the API path spell it. */
  readonly plural: string;
  /** Kind, as `apiVersion/kind` spells it. */
  readonly kind: string;
  readonly namespaced: boolean;
}

const row = (group: string, version: string, plural: string, kind: string, namespaced: boolean): WatchedResource =>
  Object.freeze({ group, version, plural, kind, namespaced });

/** The seventeen kinds the topology of a cluster is built from. */
export const WATCHED_RESOURCES: readonly WatchedResource[] = Object.freeze([
  row('', 'v1', 'namespaces', 'Namespace', false),
  row('', 'v1', 'nodes', 'Node', false),
  row('', 'v1', 'pods', 'Pod', true),
  row('', 'v1', 'services', 'Service', true),
  row('', 'v1', 'persistentvolumeclaims', 'PersistentVolumeClaim', true),
  row('', 'v1', 'persistentvolumes', 'PersistentVolume', false),
  row('apps', 'v1', 'deployments', 'Deployment', true),
  row('apps', 'v1', 'replicasets', 'ReplicaSet', true),
  row('apps', 'v1', 'statefulsets', 'StatefulSet', true),
  row('apps', 'v1', 'daemonsets', 'DaemonSet', true),
  row('batch', 'v1', 'jobs', 'Job', true),
  row('batch', 'v1', 'cronjobs', 'CronJob', true),
  row('discovery.k8s.io', 'v1', 'endpointslices', 'EndpointSlice', true),
  row('networking.k8s.io', 'v1', 'ingresses', 'Ingress', true),
  row('networking.k8s.io', 'v1', 'ingressclasses', 'IngressClass', false),
  row('networking.k8s.io', 'v1', 'networkpolicies', 'NetworkPolicy', true),
  row('storage.k8s.io', 'v1', 'storageclasses', 'StorageClass', false),
]);

/** Resources that are never watched, whatever RBAC a cluster happens to grant. */
export const NEVER_WATCHED: readonly string[] = Object.freeze(['secrets', 'configmaps']);

/** `apiVersion` of a watched resource (`v1`, `apps/v1`). */
export const apiVersionOf = (resource: WatchedResource): string =>
  resource.group === '' ? resource.version : `${resource.group}/${resource.version}`;

/** Cluster-wide list path of a watched resource (`/api/v1/pods`, `/apis/apps/v1/deployments`). */
export const listPathOf = (resource: WatchedResource): string =>
  resource.group === '' ? `/api/${resource.version}/${resource.plural}` : `/apis/${resource.group}/${resource.version}/${resource.plural}`;
