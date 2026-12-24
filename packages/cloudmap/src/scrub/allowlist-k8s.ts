// SPDX-License-Identifier: MIT

/**
 * Raw allowlist for Kubernetes types, keyed by the version-less type key
 * (`core/Pod`, `apps/Deployment`) so an API-version promotion never changes the
 * rule that applies. The list is positive: anything not listed is dropped.
 * Secrets and ConfigMaps have no entry because collectors never read them.
 */
import type { RawAllowlist, RawAllowlistRule } from './allowlist-types.js';

/** Annotation prefixes kept on every kind; every other annotation is dropped. */
export const K8S_ANNOTATION_PREFIXES: readonly string[] = Object.freeze([
  'service.beta.kubernetes.io/',
  'service.kubernetes.io/',
  'networking.gke.io/',
  'cloud.google.com/',
  'alb.ingress.kubernetes.io/',
  'kubernetes.io/ingress.class',
]);

const METADATA = ['metadata.name', 'metadata.namespace', 'metadata.uid', 'metadata.labels', 'metadata.ownerReferences', 'metadata.creationTimestamp', 'metadata.annotations'];

const podSpec = (prefix: string): readonly string[] => [
  `${prefix}spec.nodeName`,
  `${prefix}spec.serviceAccountName`,
  `${prefix}spec.containers[].name`,
  `${prefix}spec.containers[].image`,
  `${prefix}spec.containers[].ports`,
  `${prefix}spec.containers[].resources`,
  `${prefix}spec.initContainers[].name`,
  `${prefix}spec.initContainers[].image`,
];
const POD_STATUS = ['status.phase', 'status.podIP', 'status.hostIP', 'status.startTime', 'status.containerStatuses[].name', 'status.containerStatuses[].image', 'status.containerStatuses[].imageID', 'status.containerStatuses[].containerID'];

const kind = (keep: readonly string[], extra: Partial<RawAllowlistRule> = {}): RawAllowlistRule => ({
  keep: [...METADATA, ...keep],
  keyPrefixes: { 'metadata.annotations': K8S_ANNOTATION_PREFIXES },
  ...extra,
});

const WORKLOAD = ['spec.replicas', 'spec.selector', 'spec.template.metadata.labels', ...podSpec('spec.template.'), 'status.replicas', 'status.readyReplicas', 'status.availableReplicas', 'status.updatedReplicas', 'status.currentReplicas', 'status.desiredNumberScheduled', 'status.numberReady', 'status.observedGeneration'];
const JOB = ['spec.schedule', 'spec.suspend', 'spec.parallelism', 'spec.completions', 'status.active', 'status.lastScheduleTime', 'status.succeeded', 'status.failed'];

/** Kubernetes section of the default allowlist. */
export const K8S_RAW_ALLOWLIST: RawAllowlist = Object.freeze({
  'cm::Cluster': { keep: ['*'] },
  'cm::Container': { keep: ['*'] },
  'core/Namespace': kind(['status.phase']),
  'core/Pod': kind([...podSpec(''), ...POD_STATUS]),
  'apps/Deployment': kind(WORKLOAD),
  'apps/StatefulSet': kind(WORKLOAD),
  'apps/DaemonSet': kind(WORKLOAD),
  'apps/ReplicaSet': kind(WORKLOAD),
  'batch/Job': kind([...JOB, 'spec.template.metadata.labels', ...podSpec('spec.template.')]),
  'batch/CronJob': kind([...JOB, ...podSpec('spec.jobTemplate.spec.template.')]),
  'core/Service': kind(['spec.type', 'spec.clusterIP', 'spec.clusterIPs', 'spec.ports', 'spec.selector', 'spec.externalName', 'spec.loadBalancerIP', 'status.loadBalancer.ingress']),
  'networking.k8s.io/Ingress': kind(['spec.ingressClassName', 'spec.rules[].host', 'spec.rules[].http.paths[].path', 'spec.rules[].http.paths[].pathType', 'spec.rules[].http.paths[].backend.service', 'status.loadBalancer.ingress']),
  'core/Node': kind(['spec.providerID', 'spec.unschedulable', 'spec.taints', 'status.addresses', 'status.nodeInfo.systemUUID', 'status.nodeInfo.kubeletVersion', 'status.nodeInfo.osImage', 'status.nodeInfo.architecture', 'status.nodeInfo.operatingSystem', 'status.nodeInfo.containerRuntimeVersion', 'status.capacity', 'status.allocatable', 'status.conditions[].type', 'status.conditions[].status']),
  'core/PersistentVolumeClaim': kind(['spec.volumeName', 'spec.storageClassName', 'spec.accessModes', 'spec.resources.requests.storage', 'status.phase', 'status.capacity']),
  'core/PersistentVolume': kind(['spec.capacity', 'spec.accessModes', 'spec.storageClassName', 'spec.persistentVolumeReclaimPolicy', 'spec.claimRef', 'spec.csi.driver', 'spec.csi.volumeHandle', 'spec.awsElasticBlockStore.volumeID', 'spec.gcePersistentDisk.pdName', 'spec.azureDisk.diskURI', 'status.phase']),
  'storage.k8s.io/StorageClass': kind(['provisioner', 'parameters', 'reclaimPolicy', 'volumeBindingMode', 'allowVolumeExpansion'], { keysOnly: ['parameters'] }),
  'networking.k8s.io/NetworkPolicy': kind(['spec.podSelector', 'spec.policyTypes', 'spec.ingress[].from', 'spec.ingress[].ports', 'spec.egress[].to', 'spec.egress[].ports']),
  'autoscaling/HorizontalPodAutoscaler': kind(['spec.scaleTargetRef', 'spec.minReplicas', 'spec.maxReplicas', 'status.currentReplicas', 'status.desiredReplicas']),
  'discovery.k8s.io/EndpointSlice': kind(['addressType', 'ports', 'endpoints[].targetRef.uid', 'endpoints[].targetRef.kind', 'endpoints[].targetRef.name', 'endpoints[].conditions']),
  'core/ServiceAccount': kind(['automountServiceAccountToken']),
});
