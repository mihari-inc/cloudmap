// SPDX-License-Identifier: MIT

/**
 * kube-state-metrics samples → per-object facts.
 *
 * KSM describes one Kubernetes object through several series (`kube_pod_info`,
 * `kube_pod_owner`, `kube_pod_status_phase`, …), each carrying the object's
 * name labels plus a few facts. This module folds a bag of last-value samples
 * back into one record per node, namespace, workload and pod. Only the
 * families the chart allowlist ships are read ({@link KSM_METRIC_FAMILIES});
 * anything else is ignored, so cAdvisor or application series in the same
 * result set cost nothing.
 */
import type { AttrMap, KsmSample } from './types.js';
import { compact, nonEmpty } from './types.js';

/** Controller kinds a pod or a job can be owned by. */
export type KsmWorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'ReplicaSet' | 'Job' | 'CronJob';

export interface KsmOwner {
  readonly kind: string;
  readonly name: string;
}

export interface KsmNodeFacts {
  readonly name: string;
  readonly providerId?: string;
  readonly internalIp?: string;
  readonly systemUuid?: string;
  readonly kubeletVersion?: string;
  readonly osImage?: string;
  readonly runtimeVersion?: string;
  readonly tags: AttrMap;
  readonly cpu?: number;
  readonly memoryBytes?: number;
  /** `Ready` condition; `undefined` when KSM reported none. */
  readonly ready?: boolean;
}

export interface KsmNamespaceFacts {
  readonly name: string;
  readonly phase?: string;
  readonly tags: AttrMap;
}

export interface KsmWorkloadFacts {
  readonly kind: KsmWorkloadKind;
  readonly namespace: string;
  readonly name: string;
  readonly tags: AttrMap;
  readonly owner?: KsmOwner;
  readonly desired?: number;
  readonly ready?: number;
  readonly succeeded?: number;
  readonly failed?: number;
  readonly active?: number;
}

export interface KsmContainerFacts {
  readonly name: string;
  readonly image?: string;
  readonly containerId?: string;
  readonly state?: 'running' | 'waiting' | 'terminated';
}

export interface KsmPodFacts {
  readonly namespace: string;
  readonly name: string;
  readonly uid?: string;
  readonly node?: string;
  readonly podIp?: string;
  readonly hostIp?: string;
  readonly phase?: string;
  readonly owner?: KsmOwner;
  readonly tags: AttrMap;
  readonly containers: readonly KsmContainerFacts[];
}

/** Every object the samples described, each list sorted by its key. */
export interface KsmObjects {
  /** The `cluster` tag the collectors chart stamps on every series, when set. */
  readonly clusterTag?: string;
  readonly nodes: readonly KsmNodeFacts[];
  readonly namespaces: readonly KsmNamespaceFacts[];
  readonly workloads: readonly KsmWorkloadFacts[];
  readonly pods: readonly KsmPodFacts[];
}

interface WorkloadFamily {
  readonly prefix: string;
  readonly kind: KsmWorkloadKind;
  readonly label: string;
}

const WORKLOAD_FAMILIES: readonly WorkloadFamily[] = Object.freeze([
  { prefix: 'kube_deployment_', kind: 'Deployment', label: 'deployment' },
  { prefix: 'kube_statefulset_', kind: 'StatefulSet', label: 'statefulset' },
  { prefix: 'kube_daemonset_', kind: 'DaemonSet', label: 'daemonset' },
  { prefix: 'kube_replicaset_', kind: 'ReplicaSet', label: 'replicaset' },
  { prefix: 'kube_job_', kind: 'Job', label: 'job_name' },
  { prefix: 'kube_cronjob_', kind: 'CronJob', label: 'cronjob' },
]);

type NumericField = 'desired' | 'ready' | 'succeeded' | 'failed' | 'active';

const WORKLOAD_NUMBERS: Readonly<Record<string, NumericField>> = Object.freeze({
  kube_deployment_spec_replicas: 'desired',
  kube_deployment_status_replicas_available: 'ready',
  kube_statefulset_replicas: 'desired',
  kube_statefulset_status_replicas_ready: 'ready',
  kube_daemonset_status_desired_number_scheduled: 'desired',
  kube_daemonset_status_number_ready: 'ready',
  kube_job_status_succeeded: 'succeeded',
  kube_job_status_failed: 'failed',
  kube_job_status_active: 'active',
});

/** The metric families the builder reads; the chart allowlist is a superset. */
export const KSM_METRIC_FAMILIES: readonly string[] = Object.freeze([
  'kube_node_info',
  'kube_node_labels',
  'kube_node_status_allocatable',
  'kube_node_status_condition',
  'kube_namespace_status_phase',
  'kube_namespace_labels',
  'kube_pod_info',
  'kube_pod_owner',
  'kube_pod_status_phase',
  'kube_pod_labels',
  'kube_pod_container_info',
  'kube_pod_container_status_running',
  'kube_pod_container_status_waiting',
  'kube_pod_container_status_terminated',
  ...Object.keys(WORKLOAD_NUMBERS),
  ...WORKLOAD_FAMILIES.flatMap((f) => [`${f.prefix}info`, `${f.prefix}labels`, `${f.prefix}owner`]),
]);

const LABEL_PREFIX = 'label_';

/** KSM sanitises label keys (`app.kubernetes.io/name` → `app_kubernetes_io_name`); the well-known ones are restored. */
const KNOWN_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({
  app_kubernetes_io_name: 'app.kubernetes.io/name',
  app_kubernetes_io_instance: 'app.kubernetes.io/instance',
  app_kubernetes_io_component: 'app.kubernetes.io/component',
  app_kubernetes_io_part_of: 'app.kubernetes.io/part-of',
  app_kubernetes_io_version: 'app.kubernetes.io/version',
  app_kubernetes_io_managed_by: 'app.kubernetes.io/managed-by',
  topology_kubernetes_io_zone: 'topology.kubernetes.io/zone',
  topology_kubernetes_io_region: 'topology.kubernetes.io/region',
  failure_domain_beta_kubernetes_io_zone: 'failure-domain.beta.kubernetes.io/zone',
  failure_domain_beta_kubernetes_io_region: 'failure-domain.beta.kubernetes.io/region',
  kubernetes_io_hostname: 'kubernetes.io/hostname',
  kubernetes_io_os: 'kubernetes.io/os',
  kubernetes_io_arch: 'kubernetes.io/arch',
  node_kubernetes_io_instance_type: 'node.kubernetes.io/instance-type',
  eks_amazonaws_com_nodegroup: 'eks.amazonaws.com/nodegroup',
  cloud_google_com_gke_nodepool: 'cloud.google.com/gke-nodepool',
  kubernetes_azure_com_agentpool: 'kubernetes.azure.com/agentpool',
});

/** Tags of a `kube_*_labels` sample: `label_*` keys restored where known, the rest kept without the prefix. */
export const tagsOfLabels = (labels: AttrMap): AttrMap =>
  Object.freeze(
    Object.fromEntries(
      Object.entries(labels)
        .filter(([key, value]) => key.startsWith(LABEL_PREFIX) && value !== '')
        .map(([key, value]) => [KNOWN_LABEL_KEYS[key.slice(LABEL_PREFIX.length)] ?? key.slice(LABEL_PREFIX.length), value]),
    ),
  );

/** Mutable drafts of the facts; `?: T | undefined` so a handler may assign `undefined` before {@link compact} drops it. */
type Draft<T> = { -readonly [K in keyof T]: T[K] | undefined };
interface ContainerDraft extends Draft<KsmContainerFacts> { name: string }
interface PodDraft extends Draft<Omit<KsmPodFacts, 'containers'>> { namespace: string; name: string; tags: AttrMap; containers: ContainerDraft[] }
interface NodeDraft extends Draft<KsmNodeFacts> { name: string; tags: AttrMap }
interface NamespaceDraft extends Draft<KsmNamespaceFacts> { name: string; tags: AttrMap }
interface WorkloadDraft extends Draft<KsmWorkloadFacts> { kind: KsmWorkloadKind; namespace: string; name: string; tags: AttrMap }
interface Drafts {
  clusterTag?: string | undefined;
  readonly nodes: Map<string, NodeDraft>;
  readonly namespaces: Map<string, NamespaceDraft>;
  readonly workloads: Map<string, WorkloadDraft>;
  readonly pods: Map<string, PodDraft>;
}

const upsert = <T>(map: Map<string, T>, key: string, create: () => T): T => {
  const found = map.get(key);
  if (found !== undefined) return found;
  const created = create();
  map.set(key, created);
  return created;
};

const NONE = '<none>';
const ownerOf = (kind: string | undefined, name: string | undefined): KsmOwner | undefined =>
  kind === undefined || name === undefined || kind === NONE || name === NONE ? undefined : { kind, name };

const nodeOf = (d: Drafts, l: AttrMap): NodeDraft | undefined => {
  const name = nonEmpty(l['node']);
  return name === undefined ? undefined : upsert<NodeDraft>(d.nodes, name, () => ({ name, tags: {} }));
};

const podOf = (d: Drafts, l: AttrMap): PodDraft | undefined => {
  const namespace = nonEmpty(l['namespace']);
  const name = nonEmpty(l['pod']);
  if (namespace === undefined || name === undefined) return undefined;
  return upsert<PodDraft>(d.pods, `${namespace}/${name}`, () => ({ namespace, name, tags: {}, containers: [] }));
};

const applyNode = (d: Drafts, s: KsmSample): void => {
  const node = nodeOf(d, s.labels);
  if (node === undefined) return;
  const l = s.labels;
  if (s.metricName === 'kube_node_info') {
    Object.assign(node, compact<Partial<KsmNodeFacts>>({
      providerId: nonEmpty(l['provider_id']),
      internalIp: nonEmpty(l['internal_ip']),
      systemUuid: nonEmpty(l['system_uuid']),
      kubeletVersion: nonEmpty(l['kubelet_version']),
      osImage: nonEmpty(l['os_image']),
      runtimeVersion: nonEmpty(l['container_runtime_version']),
    }));
  } else if (s.metricName === 'kube_node_labels') node.tags = { ...node.tags, ...tagsOfLabels(l) };
  else if (s.metricName === 'kube_node_status_allocatable') {
    if (l['resource'] === 'cpu') node.cpu = s.value;
    if (l['resource'] === 'memory') node.memoryBytes = s.value;
  } else if (s.metricName === 'kube_node_status_condition' && l['condition'] === 'Ready' && s.value === 1) node.ready = l['status'] === 'true';
};

const applyNamespace = (d: Drafts, s: KsmSample): void => {
  const name = nonEmpty(s.labels['namespace']);
  if (name === undefined) return;
  const namespace = upsert<NamespaceDraft>(d.namespaces, name, () => ({ name, tags: {} }));
  if (s.metricName === 'kube_namespace_status_phase' && s.value === 1) namespace.phase = nonEmpty(s.labels['phase']);
  if (s.metricName === 'kube_namespace_labels') namespace.tags = { ...namespace.tags, ...tagsOfLabels(s.labels) };
};

const CONTAINER_STATES: Readonly<Record<string, KsmContainerFacts['state']>> = Object.freeze({
  kube_pod_container_status_running: 'running',
  kube_pod_container_status_waiting: 'waiting',
  kube_pod_container_status_terminated: 'terminated',
});

const applyContainer = (pod: PodDraft, s: KsmSample): void => {
  const name = nonEmpty(s.labels['container']);
  if (name === undefined) return;
  const container = pod.containers.find((c) => c.name === name) ?? pod.containers[pod.containers.push({ name }) - 1];
  if (container === undefined) return;
  if (s.metricName === 'kube_pod_container_info') {
    Object.assign(container, compact<Partial<KsmContainerFacts>>({ image: nonEmpty(s.labels['image']), containerId: nonEmpty(s.labels['container_id']) }));
  } else if (s.value === 1) {
    const state = CONTAINER_STATES[s.metricName];
    if (state !== undefined) container.state = state;
  }
};

const applyPod = (d: Drafts, s: KsmSample): void => {
  const pod = podOf(d, s.labels);
  if (pod === undefined) return;
  const l = s.labels;
  if (s.metricName === 'kube_pod_info') {
    Object.assign(pod, compact<Partial<KsmPodFacts>>({
      uid: nonEmpty(l['uid']),
      node: nonEmpty(l['node']),
      podIp: nonEmpty(l['pod_ip']),
      hostIp: nonEmpty(l['host_ip']),
      owner: pod.owner ?? ownerOf(nonEmpty(l['created_by_kind']), nonEmpty(l['created_by_name'])),
    }));
  } else if (s.metricName === 'kube_pod_owner') {
    if (l['owner_is_controller'] !== 'false') pod.owner = ownerOf(nonEmpty(l['owner_kind']), nonEmpty(l['owner_name'])) ?? pod.owner;
  } else if (s.metricName === 'kube_pod_status_phase') {
    if (s.value === 1) pod.phase = nonEmpty(l['phase']);
  } else if (s.metricName === 'kube_pod_labels') pod.tags = { ...pod.tags, ...tagsOfLabels(l) };
  else if (s.metricName.startsWith('kube_pod_container_')) applyContainer(pod, s);
};

const applyWorkload = (d: Drafts, s: KsmSample, family: WorkloadFamily): void => {
  const namespace = nonEmpty(s.labels['namespace']);
  const name = nonEmpty(s.labels[family.label]);
  if (namespace === undefined || name === undefined) return;
  const workload = upsert<WorkloadDraft>(d.workloads, `${namespace}/${family.kind}/${name}`, () => ({ kind: family.kind, namespace, name, tags: {} }));
  const field = WORKLOAD_NUMBERS[s.metricName];
  if (field !== undefined) workload[field] = s.value;
  else if (s.metricName === `${family.prefix}labels`) workload.tags = { ...workload.tags, ...tagsOfLabels(s.labels) };
  else if (s.metricName === `${family.prefix}owner`) workload.owner = ownerOf(nonEmpty(s.labels['owner_kind']), nonEmpty(s.labels['owner_name']));
};

const apply = (d: Drafts, s: KsmSample): void => {
  d.clusterTag ??= nonEmpty(s.labels['cluster']);
  if (s.metricName.startsWith('kube_node_')) applyNode(d, s);
  else if (s.metricName.startsWith('kube_namespace_')) applyNamespace(d, s);
  else if (s.metricName.startsWith('kube_pod_')) applyPod(d, s);
  else {
    const family = WORKLOAD_FAMILIES.find((f) => s.metricName.startsWith(f.prefix));
    if (family !== undefined) applyWorkload(d, s, family);
  }
};

const sorted = <T extends object>(map: Map<string, Draft<T>>): readonly T[] =>
  Object.freeze([...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, value]) => Object.freeze(compact<T>({ ...value }))));

const frozenPod = (pod: PodDraft): KsmPodFacts =>
  Object.freeze(compact<KsmPodFacts>({ ...pod, containers: Object.freeze(pod.containers.map((c) => Object.freeze(compact<KsmContainerFacts>({ ...c })))) }));

/** Folds samples into per-object facts; the samples are never modified. */
export const groupKsmSamples = (samples: readonly KsmSample[]): KsmObjects => {
  const drafts: Drafts = { nodes: new Map(), namespaces: new Map(), workloads: new Map(), pods: new Map() };
  for (const sample of samples) apply(drafts, sample);
  return Object.freeze(
    compact<KsmObjects>({
      clusterTag: drafts.clusterTag,
      nodes: sorted<KsmNodeFacts>(drafts.nodes),
      namespaces: sorted<KsmNamespaceFacts>(drafts.namespaces),
      workloads: sorted<KsmWorkloadFacts>(drafts.workloads),
      pods: [...drafts.pods.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, pod]) => frozenPod(pod)),
    }),
  );
};
