// SPDX-License-Identifier: MIT

/**
 * Hand-written Kubernetes registry keyed by version-less `group/Kind` (the core
 * group is `core`). Secrets and ConfigMaps are never collected and have no row.
 */
import type { TypeEntry } from './types.js';

const row = (type: string, kind: TypeEntry['kind'], category: TypeEntry['category'], service: string, icon: string): TypeEntry =>
  Object.freeze({ provider: 'kubernetes', type, kind, category, service, icon });

/** Kubernetes rows (`cm::` types are synthetic: the cluster itself and containers). */
export const K8S_TYPES: readonly TypeEntry[] = Object.freeze([
  row('cm::Cluster', 'container_cluster', 'compute', 'cm', 'k8s:control-plane'),
  row('cm::Container', 'container', 'compute', 'cm', 'lu:box'),
  row('core/Namespace', 'k8s_namespace', 'management', 'core', 'k8s:ns'),
  row('core/Node', 'k8s_node', 'compute', 'core', 'k8s:node'),
  row('apps/Deployment', 'k8s_workload', 'compute', 'apps', 'k8s:deploy'),
  row('apps/StatefulSet', 'k8s_workload', 'compute', 'apps', 'k8s:sts'),
  row('apps/DaemonSet', 'k8s_workload', 'compute', 'apps', 'k8s:ds'),
  row('apps/ReplicaSet', 'k8s_workload', 'compute', 'apps', 'k8s:rs'),
  row('core/ReplicationController', 'k8s_workload', 'compute', 'core', 'k8s:rs'),
  row('batch/Job', 'k8s_workload', 'compute', 'batch', 'k8s:job'),
  row('batch/CronJob', 'k8s_workload', 'compute', 'batch', 'k8s:cronjob'),
  row('core/Pod', 'k8s_pod', 'compute', 'core', 'k8s:pod'),
  row('core/Service', 'k8s_service', 'networking', 'core', 'k8s:svc'),
  row('core/Endpoints', 'unknown', 'networking', 'core', 'k8s:ep'),
  row('discovery.k8s.io/EndpointSlice', 'unknown', 'networking', 'discovery', 'k8s:ep'),
  row('networking.k8s.io/Ingress', 'k8s_ingress', 'networking', 'networking', 'k8s:ing'),
  row('networking.k8s.io/IngressClass', 'unknown', 'networking', 'networking', 'k8s:ing'),
  row('networking.k8s.io/NetworkPolicy', 'security_group', 'security', 'networking', 'k8s:netpol'),
  row('gateway.networking.k8s.io/Gateway', 'k8s_ingress', 'networking', 'gateway', 'k8s:ing'),
  row('gateway.networking.k8s.io/HTTPRoute', 'route', 'networking', 'gateway', 'lu:route'),
  row('core/PersistentVolumeClaim', 'volume', 'storage', 'core', 'k8s:pvc'),
  row('core/PersistentVolume', 'volume', 'storage', 'core', 'k8s:pv'),
  row('storage.k8s.io/StorageClass', 'unknown', 'storage', 'storage', 'k8s:sc'),
  row('autoscaling/HorizontalPodAutoscaler', 'unknown', 'compute', 'autoscaling', 'k8s:hpa'),
  row('policy/PodDisruptionBudget', 'unknown', 'compute', 'policy', 'lu:shield'),
  row('core/ServiceAccount', 'iam_user', 'access_control', 'core', 'k8s:sa'),
  row('rbac.authorization.k8s.io/Role', 'iam_policy', 'access_control', 'rbac', 'k8s:role'),
  row('rbac.authorization.k8s.io/ClusterRole', 'iam_policy', 'access_control', 'rbac', 'k8s:c-role'),
  row('rbac.authorization.k8s.io/RoleBinding', 'iam_policy', 'access_control', 'rbac', 'k8s:rb'),
  row('rbac.authorization.k8s.io/ClusterRoleBinding', 'iam_policy', 'access_control', 'rbac', 'k8s:crb'),
  row('core/ResourceQuota', 'unknown', 'management', 'core', 'k8s:quota'),
  row('core/LimitRange', 'unknown', 'management', 'core', 'k8s:limits'),
  row('apiextensions.k8s.io/CustomResourceDefinition', 'unknown', 'management', 'apiextensions', 'k8s:crd'),
]);
