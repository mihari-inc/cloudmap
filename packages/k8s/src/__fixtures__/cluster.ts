// SPDX-License-Identifier: MIT

/**
 * A hand-written three-namespace cluster: `kube-system` (whose UID is the
 * cluster identity), `shop` and `ops`.
 *
 * These are API objects as an API server returns them — owner chains, planted
 * credentials, `managedFields` and all — never a recording of a live cluster:
 * this package is tested without ever contacting a cluster. Shapes follow the
 * Kubernetes API reference for v1.31.
 */
import type { KubeObject } from '../api-types.js';
import { UID, meta, owner } from './meta.js';
import { annotations, container, podSpec } from './planted.js';

export { CLUSTER_UID, UID } from './meta.js';

const namespace = (name: string, id: string, labels: Readonly<Record<string, string>>): KubeObject => ({
  apiVersion: 'v1',
  kind: 'Namespace',
  metadata: meta(name, id, { labels }),
  spec: { finalizers: ['kubernetes'] },
  status: { phase: 'Active' },
});

/** The three namespaces; `kube-system` carries the cluster identity. */
export const namespaces: readonly KubeObject[] = Object.freeze([
  namespace('kube-system', UID.kubeSystem, { 'kubernetes.io/metadata.name': 'kube-system' }),
  namespace('shop', UID.shop, { 'kubernetes.io/metadata.name': 'shop', team: 'checkout' }),
  namespace('ops', UID.ops, { 'kubernetes.io/metadata.name': 'ops', team: 'platform' }),
]);

const node = (name: string, id: string, zone: string, providerID: string, ip: string): KubeObject => ({
  apiVersion: 'v1',
  kind: 'Node',
  metadata: meta(name, id, {
    labels: {
      'kubernetes.io/hostname': name,
      'topology.kubernetes.io/zone': zone,
      'topology.kubernetes.io/region': 'eu-west-1',
      'node.kubernetes.io/instance-type': 'm6i.large',
      'eks.amazonaws.com/nodegroup': 'general',
    },
  }),
  spec: { providerID, unschedulable: false, podCIDR: '10.244.1.0/24' },
  status: {
    addresses: [
      { type: 'InternalIP', address: ip },
      { type: 'Hostname', address: name },
    ],
    capacity: { cpu: '2', memory: '3963084Ki', pods: '29' },
    allocatable: { cpu: '1930m', memory: '3427212Ki', pods: '29' },
    conditions: [
      { type: 'MemoryPressure', status: 'False' },
      { type: 'Ready', status: 'True', reason: 'KubeletReady' },
    ],
    nodeInfo: { systemUUID: 'ec2f1c2a-0000-0000-0000-000000000001', kubeletVersion: 'v1.31.2', osImage: 'Bottlerocket OS 1.26.1' },
    images: [{ names: ['registry.example.com/shop/web:1.42.0'], sizeBytes: 91_000_000 }],
  },
});

/** Two AWS nodes, one per availability zone. */
export const nodes: readonly KubeObject[] = Object.freeze([
  node('ip-10-0-1-10.eu-west-1.compute.internal', UID.nodeA, 'eu-west-1a', 'aws:///eu-west-1a/i-0abc123def456789a', '10.0.1.10'),
  node('ip-10-0-2-20.eu-west-1.compute.internal', UID.nodeB, 'eu-west-1b', 'aws:///eu-west-1b/i-0def456abc789012b', '10.0.2.20'),
]);

const template = (labels: Readonly<Record<string, string>>, spec: Record<string, unknown>): Record<string, unknown> => ({
  metadata: { labels, annotations },
  spec,
});

const webLabels = { app: 'web', 'app.kubernetes.io/name': 'web' };
const podLabels = { ...webLabels, 'pod-template-hash': '7d9f8c6b5' };

/** `shop/web`: Deployment → ReplicaSet → Pod → two containers. */
export const webDeployment: KubeObject = {
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: meta('web', UID.webDeployment, { namespace: 'shop', labels: webLabels }),
  spec: {
    replicas: 2,
    selector: { matchLabels: { app: 'web' } },
    strategy: { type: 'RollingUpdate' },
    template: template(webLabels, podSpec('', [container('web', 'registry.example.com/shop/web:1.42.0', 8080)], 'data-web')),
  },
  status: { replicas: 2, readyReplicas: 2, availableReplicas: 2, observedGeneration: 4 },
};

export const webReplicaSet: KubeObject = {
  apiVersion: 'apps/v1',
  kind: 'ReplicaSet',
  metadata: meta('web-7d9f8c6b5', UID.webReplicaSet, {
    namespace: 'shop',
    labels: podLabels,
    owners: [owner('apps/v1', 'Deployment', 'web', UID.webDeployment)],
  }),
  spec: { replicas: 2, selector: { matchLabels: podLabels }, template: template(podLabels, podSpec('', [container('web', 'registry.example.com/shop/web:1.42.0', 8080)], 'data-web')) },
  status: { replicas: 2, readyReplicas: 2, availableReplicas: 2 },
};

export const webPod: KubeObject = {
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: meta('web-7d9f8c6b5-x2k9q', UID.webPod, {
    namespace: 'shop',
    labels: podLabels,
    owners: [owner('apps/v1', 'ReplicaSet', 'web-7d9f8c6b5', UID.webReplicaSet)],
  }),
  spec: podSpec('ip-10-0-1-10.eu-west-1.compute.internal', [
    container('web', 'registry.example.com/shop/web:1.42.0', 8080),
    container('sidecar', 'registry.example.com/shop/envoy:1.31.0', 15_000),
  ], 'data-web'),
  status: {
    phase: 'Running',
    podIP: '10.244.1.17',
    hostIP: '10.0.1.10',
    startTime: '2026-08-01T10:00:05Z',
    containerStatuses: [
      { name: 'web', image: 'registry.example.com/shop/web:1.42.0', imageID: 'registry.example.com/shop/web@sha256:5e2b1c9d', containerID: 'containerd://9f8e7d6c', ready: true, state: { running: { startedAt: '2026-08-01T10:00:06Z' } } },
      { name: 'sidecar', image: 'registry.example.com/shop/envoy:1.31.0', imageID: 'registry.example.com/shop/envoy@sha256:1a2b3c4d', containerID: 'containerd://1a2b3c4d', ready: true, state: { running: { startedAt: '2026-08-01T10:00:07Z' } } },
    ],
  },
};

export const webService: KubeObject = {
  apiVersion: 'v1',
  kind: 'Service',
  metadata: meta('web', UID.webService, { namespace: 'shop', labels: webLabels }),
  spec: {
    type: 'ClusterIP',
    clusterIP: '10.96.12.34',
    clusterIPs: ['10.96.12.34'],
    selector: { app: 'web' },
    ports: [{ name: 'http', port: 80, targetPort: 8080, protocol: 'TCP' }],
  },
  status: { loadBalancer: {} },
};

/** `ops/db`: a LoadBalancer Service with a real cloud load balancer behind it. */
export const dbService: KubeObject = {
  apiVersion: 'v1',
  kind: 'Service',
  metadata: meta('db', UID.dbService, { namespace: 'ops', labels: { app: 'db' } }),
  spec: {
    type: 'LoadBalancer',
    clusterIP: '10.96.44.55',
    selector: { app: 'db' },
    ports: [{ name: 'postgres', port: 5432, targetPort: 5432, protocol: 'TCP', nodePort: 31_234 }],
    externalTrafficPolicy: 'Cluster',
  },
  status: {
    loadBalancer: {
      ingress: [{ hostname: 'a1b2c3d4-123456789.eu-west-1.elb.amazonaws.com', ip: '52.18.1.2' }],
    },
  },
};

export const webIngress: KubeObject = {
  apiVersion: 'networking.k8s.io/v1',
  kind: 'Ingress',
  metadata: meta('web', UID.webIngress, { namespace: 'shop', labels: webLabels }),
  spec: {
    ingressClassName: 'alb',
    tls: [{ hosts: ['shop.example.com'], secretName: 'cm-planted-tlssecret' }],
    rules: [
      {
        host: 'shop.example.com',
        http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'web', port: { number: 80 } } } }] },
      },
    ],
  },
  status: { loadBalancer: { ingress: [{ hostname: 'k8s-shop-web-1a2b3c4d5e-123456789.eu-west-1.elb.amazonaws.com' }] } },
};

export const webEndpointSlice: KubeObject = {
  apiVersion: 'discovery.k8s.io/v1',
  kind: 'EndpointSlice',
  metadata: meta('web-abcde', UID.webSlice, { namespace: 'shop', labels: { 'kubernetes.io/service-name': 'web' } }),
  addressType: 'IPv4',
  ports: [{ name: 'http', port: 8080, protocol: 'TCP' }],
  endpoints: [
    {
      addresses: ['10.244.1.17'],
      conditions: { ready: true, serving: true, terminating: false },
      targetRef: { kind: 'Pod', name: 'web-7d9f8c6b5-x2k9q', namespace: 'shop', uid: UID.webPod },
      nodeName: 'ip-10-0-1-10.eu-west-1.compute.internal',
    },
  ],
};

export const webClaim: KubeObject = {
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  metadata: meta('data-web', UID.webClaim, { namespace: 'shop' }),
  spec: { volumeName: 'pvc-7a8b9c0d', storageClassName: 'gp3', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '20Gi' } } },
  status: { phase: 'Bound', capacity: { storage: '20Gi' } },
};

export const webPolicy: KubeObject = {
  apiVersion: 'networking.k8s.io/v1',
  kind: 'NetworkPolicy',
  metadata: meta('web-allow', UID.webPolicy, { namespace: 'shop' }),
  spec: {
    podSelector: { matchLabels: { app: 'web' } },
    policyTypes: ['Ingress'],
    ingress: [{ from: [{ namespaceSelector: { matchLabels: { team: 'platform' } } }], ports: [{ port: 8080, protocol: 'TCP' }] }],
  },
};

export const dbStatefulSet: KubeObject = {
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  metadata: meta('db', UID.dbStatefulSet, { namespace: 'ops', labels: { app: 'db' } }),
  spec: {
    replicas: 1,
    serviceName: 'db',
    selector: { matchLabels: { app: 'db' } },
    template: template({ app: 'db' }, podSpec('', [container('db', 'registry.example.com/ops/postgres:16.3', 5432)])),
  },
  status: { replicas: 1, readyReplicas: 1, availableReplicas: 1 },
};

export const dbPod: KubeObject = {
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: meta('db-0', UID.dbPod, { namespace: 'ops', labels: { app: 'db' }, owners: [owner('apps/v1', 'StatefulSet', 'db', UID.dbStatefulSet)] }),
  spec: podSpec('ip-10-0-2-20.eu-west-1.compute.internal', [container('db', 'registry.example.com/ops/postgres:16.3', 5432)]),
  status: { phase: 'Running', podIP: '10.244.2.31', hostIP: '10.0.2.20' },
};

export const agentDaemonSet: KubeObject = {
  apiVersion: 'apps/v1',
  kind: 'DaemonSet',
  metadata: meta('agent', UID.agentDaemonSet, { namespace: 'ops', labels: { app: 'agent' } }),
  spec: { selector: { matchLabels: { app: 'agent' } }, template: template({ app: 'agent' }, podSpec('', [container('agent', 'registry.example.com/ops/agent:2.1.0', 9100)])) },
  status: { desiredNumberScheduled: 2, numberReady: 2 },
};

export const agentPod: KubeObject = {
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: meta('agent-x2k9q', UID.agentPod, { namespace: 'ops', labels: { app: 'agent' }, owners: [owner('apps/v1', 'DaemonSet', 'agent', UID.agentDaemonSet)] }),
  spec: podSpec('ip-10-0-1-10.eu-west-1.compute.internal', [container('agent', 'registry.example.com/ops/agent:2.1.0', 9100)]),
  status: { phase: 'Running', podIP: '10.244.1.18', hostIP: '10.0.1.10' },
};

export const backupCronJob: KubeObject = {
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  metadata: meta('backup', UID.backupCronJob, { namespace: 'ops' }),
  spec: {
    schedule: '17 2 * * *',
    suspend: false,
    jobTemplate: { spec: { template: template({ app: 'backup' }, podSpec('', [container('backup', 'registry.example.com/ops/backup:3.0.1', 0)])) } },
  },
  status: { active: [], lastScheduleTime: '2026-09-08T02:17:00Z' },
};

export const backupJob: KubeObject = {
  apiVersion: 'batch/v1',
  kind: 'Job',
  metadata: meta('backup-29123', UID.backupJob, { namespace: 'ops', owners: [owner('batch/v1', 'CronJob', 'backup', UID.backupCronJob)] }),
  spec: { parallelism: 1, completions: 1, template: template({ app: 'backup' }, podSpec('', [container('backup', 'registry.example.com/ops/backup:3.0.1', 0)])) },
  status: { succeeded: 1 },
};

export const backupPod: KubeObject = {
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: meta('backup-29123-7g2kd', UID.backupPod, { namespace: 'ops', labels: { app: 'backup' }, owners: [owner('batch/v1', 'Job', 'backup-29123', UID.backupJob)] }),
  spec: podSpec('ip-10-0-2-20.eu-west-1.compute.internal', [container('backup', 'registry.example.com/ops/backup:3.0.1', 0)]),
  status: { phase: 'Succeeded', podIP: '10.244.2.32', hostIP: '10.0.2.20' },
};

export const volume: KubeObject = {
  apiVersion: 'v1',
  kind: 'PersistentVolume',
  metadata: meta('pvc-7a8b9c0d', UID.volume),
  spec: {
    capacity: { storage: '20Gi' },
    accessModes: ['ReadWriteOnce'],
    storageClassName: 'gp3',
    persistentVolumeReclaimPolicy: 'Delete',
    claimRef: { kind: 'PersistentVolumeClaim', namespace: 'shop', name: 'data-web', uid: UID.webClaim },
    csi: {
      driver: 'ebs.csi.aws.com',
      volumeHandle: 'vol-0a1b2c3d4e5f60718',
      nodeStageSecretRef: { name: 'cm-planted-volumesecret', namespace: 'kube-system' },
    },
  },
  status: { phase: 'Bound' },
};

export const storageClass: KubeObject = {
  apiVersion: 'storage.k8s.io/v1',
  kind: 'StorageClass',
  metadata: meta('gp3', UID.storageClass),
  provisioner: 'ebs.csi.aws.com',
  parameters: { type: 'gp3', encrypted: 'true', kmsKeyId: 'cm-planted-storageclassparameter' },
  reclaimPolicy: 'Delete',
  volumeBindingMode: 'WaitForFirstConsumer',
  allowVolumeExpansion: true,
};

export const ingressClass: KubeObject = {
  apiVersion: 'networking.k8s.io/v1',
  kind: 'IngressClass',
  metadata: meta('alb', UID.ingressClass),
  spec: { controller: 'ingress.k8s.aws/alb' },
};

/** A custom resource this build has never heard of: it must degrade, not throw. */
export const widget: KubeObject = {
  apiVersion: 'example.com/v1',
  kind: 'Widget',
  metadata: meta('sprocket', UID.widget, { namespace: 'shop' }),
  spec: { gears: 7 },
  status: { phase: 'Spinning' },
};

/** Every fixture object, in the order an informer set would first report them. */
export const clusterObjects: readonly KubeObject[] = Object.freeze([
  ...namespaces,
  ...nodes,
  webDeployment,
  webReplicaSet,
  webPod,
  webService,
  webIngress,
  webEndpointSlice,
  webClaim,
  webPolicy,
  dbStatefulSet,
  dbPod,
  dbService,
  agentDaemonSet,
  agentPod,
  backupCronJob,
  backupJob,
  backupPod,
  volume,
  storageClass,
  ingressClass,
]);
