// SPDX-License-Identifier: MIT

/**
 * kube-state-metrics last-values → a synthetic Kubernetes tree.
 *
 * Without a cloudmap sidecar, the only picture of a cluster a host has is the
 * kube-state-metrics series its collectors scrape. This builder turns them into
 * `cluster > node | namespace > workload > pod > container` resources with
 * `runs_on` / `member_of` edges, all `inferred` and sourced `otel`. Pods that
 * carry a `uid` label get the id a real scan would give them; everything else
 * gets a synthetic id, and the tree says so through `degraded`, which the host
 * turns into "Install the cloudmap sidecar for a complete map".
 *
 * `contains` edges are never emitted: they are derived from `parentId`.
 */
import { addAkas } from '../model/ids.js';
import type { Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import type { Resource, State } from '../model/resource.js';
import { resolveType } from '../registry/index.js';
import type { KsmContext } from './ksm-resources.js';
import { CLUSTER_TYPE, UNNAMED_CLUSTER, isSyntheticNativeId, ksmClusterUid, ksmResource, ksmResourceId, syntheticNativeId } from './ksm-resources.js';
import type { KsmNamespaceFacts, KsmNodeFacts, KsmObjects, KsmPodFacts, KsmWorkloadFacts, KsmWorkloadKind } from './ksm-samples.js';
import { groupKsmSamples } from './ksm-samples.js';
import type { NodeProviderRef } from './provider-id.js';
import { parseNodeProviderId, regionOfZone } from './provider-id.js';
import type { KsmSample, MetricSampleLike } from './types.js';
import { compact } from './types.js';

export { KSM_METRIC_FAMILIES } from './ksm-samples.js';
export { parseNodeProviderId } from './provider-id.js';
export type { KsmSample };

export interface KsmTreeOptions {
  /** ISO-8601 `provenance.observedAt` of every row (the end of the query window). */
  readonly observedAt: string;
  /** `kube-system` namespace uid; without it the cluster identity is synthetic. */
  readonly clusterUid?: string;
  /** Display name; defaults to the `cluster` tag of the samples, then `kubernetes`. */
  readonly clusterName?: string;
}

export interface KsmClusterIdentity {
  readonly uid: string;
  readonly name: string;
  /** `eks` / `gke` / `aks` / `kubernetes`, from the nodes' `provider_id`. */
  readonly platform: string;
  readonly cloud?: NodeProviderRef['cloud'];
  readonly region?: string;
  /** `true` when `uid` was made up because no cluster uid was supplied. */
  readonly synthetic: boolean;
}

/** Why the tree is less than a real scan. */
export type KsmDegradation = 'cluster-identity' | 'pod-uid' | 'no-nodes';

export interface KsmTree {
  readonly cluster: KsmClusterIdentity;
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
  readonly degraded: readonly KsmDegradation[];
}

/** Adapts one OTel metric sample (name, attributes, value) into a KSM sample. */
export const ksmSampleFromMetric = (sample: MetricSampleLike): KsmSample =>
  Object.freeze({ metricName: sample.metricName, labels: { ...(sample.attributes ?? {}) }, value: sample.value });

const CONTAINER_TYPE = 'cm::Container';
const NODE_TYPE = 'v1/Node';
const NAMESPACE_TYPE = 'v1/Namespace';
const POD_TYPE = 'v1/Pod';
const WORKLOAD_TYPES: Readonly<Record<KsmWorkloadKind, string>> = Object.freeze({
  Deployment: 'apps/v1/Deployment',
  StatefulSet: 'apps/v1/StatefulSet',
  DaemonSet: 'apps/v1/DaemonSet',
  ReplicaSet: 'apps/v1/ReplicaSet',
  Job: 'batch/v1/Job',
  CronJob: 'batch/v1/CronJob',
});
const PLATFORMS: Readonly<Record<NodeProviderRef['cloud'], string>> = Object.freeze({ aws: 'eks', gcp: 'gke', azure: 'aks', unknown: 'kubernetes' });
const ZONE_LABEL = 'topology.kubernetes.io/zone';
const REGION_LABEL = 'topology.kubernetes.io/region';
const POD_STATES: Readonly<Record<string, State>> = Object.freeze({ Pending: 'pending', Running: 'running', Succeeded: 'terminated', Failed: 'error', Unknown: 'unknown' });
const NAMESPACE_STATES: Readonly<Record<string, State>> = Object.freeze({ Active: 'running', Terminating: 'deleting' });
const BYTES_PER_MB = 1_048_576;
/** A ReplicaSet is `<deployment>-<pod-template-hash>`. */
const RS_SUFFIX = /-[a-z0-9]+$/;

type StateRow = { readonly state: State; readonly stateRaw?: string };

const zoneOf = (node: KsmNodeFacts, ref: NodeProviderRef | undefined): string | undefined => node.tags[ZONE_LABEL] ?? ref?.zone;
const regionOf = (node: KsmNodeFacts, ref: NodeProviderRef | undefined): string | undefined => {
  const zone = zoneOf(node, ref);
  return node.tags[REGION_LABEL] ?? (zone === undefined ? undefined : regionOfZone(zone)) ?? ref?.region;
};
const providerRefOf = (node: KsmNodeFacts): NodeProviderRef | undefined => (node.providerId === undefined ? undefined : parseNodeProviderId(node.providerId));

const clusterIdentityOf = (objects: KsmObjects, options: KsmTreeOptions): KsmClusterIdentity => {
  const refs = objects.nodes.map(providerRefOf);
  const cloud = refs.find((ref) => ref !== undefined)?.cloud;
  const name = options.clusterName ?? objects.clusterTag ?? UNNAMED_CLUSTER;
  return compact<KsmClusterIdentity>({
    uid: options.clusterUid ?? ksmClusterUid(name),
    name,
    platform: PLATFORMS[cloud ?? 'unknown'],
    cloud,
    region: objects.nodes.map((node, i) => regionOf(node, refs[i])).find((region) => region !== undefined),
    synthetic: options.clusterUid === undefined,
  });
};

const nodeState = (node: KsmNodeFacts): StateRow =>
  node.ready === undefined ? { state: 'unknown', stateRaw: 'Unknown' } : node.ready ? { state: 'running', stateRaw: 'Ready' } : { state: 'error', stateRaw: 'NotReady' };

const nodeResource = (node: KsmNodeFacts, parentId: string, context: KsmContext): Promise<Resource> => {
  const ref = providerRefOf(node);
  return ksmResource(
    compact({
      type: NODE_TYPE,
      nativeId: syntheticNativeId(resolveType('kubernetes', NODE_TYPE).typeKey, node.name),
      local: node.name,
      name: node.name,
      parentId,
      tags: node.tags,
      zone: zoneOf(node, ref),
      ...nodeState(node),
      akas: addAkas(ref?.akas ?? [], ...[node.internalIp, node.systemUuid].filter((aka): aka is string => aka !== undefined)),
      network: { privateIps: node.internalIp === undefined ? [] : [node.internalIp], publicIps: [], dnsNames: [node.name] },
      size: compact<NonNullable<Resource['size']>>({ cpu: node.cpu, memoryMb: node.memoryBytes === undefined ? undefined : Math.round(node.memoryBytes / BYTES_PER_MB), storageGb: undefined }),
      raw: {
        metadata: { name: node.name, labels: node.tags },
        spec: compact({ providerID: node.providerId }),
        status: {
          addresses: node.internalIp === undefined ? [] : [{ type: 'InternalIP', address: node.internalIp }],
          nodeInfo: compact({ systemUUID: node.systemUuid, kubeletVersion: node.kubeletVersion, osImage: node.osImage, containerRuntimeVersion: node.runtimeVersion }),
          allocatable: compact({ cpu: node.cpu, memory: node.memoryBytes }),
        },
      },
    }),
    context,
  );
};

const namespaceResource = (namespace: KsmNamespaceFacts, parentId: string, context: KsmContext): Promise<Resource> =>
  ksmResource(
    compact({
      type: NAMESPACE_TYPE,
      nativeId: syntheticNativeId(resolveType('kubernetes', NAMESPACE_TYPE).typeKey, namespace.name),
      local: namespace.name,
      name: namespace.name,
      parentId,
      tags: namespace.tags,
      state: (namespace.phase === undefined ? undefined : NAMESPACE_STATES[namespace.phase]) ?? 'unknown',
      stateRaw: namespace.phase,
      raw: { metadata: { name: namespace.name, labels: namespace.tags }, status: compact({ phase: namespace.phase }) },
    }),
    context,
  );

const workloadState = (w: KsmWorkloadFacts): StateRow => {
  if (w.kind === 'CronJob') return { state: 'available' };
  if (w.kind === 'Job') {
    if ((w.succeeded ?? 0) > 0) return { state: 'terminated', stateRaw: 'Complete' };
    if ((w.failed ?? 0) > 0) return { state: 'error', stateRaw: 'Failed' };
    if (w.active === undefined) return { state: 'unknown' };
    return w.active > 0 ? { state: 'running', stateRaw: 'Active' } : { state: 'pending' };
  }
  if (w.desired === undefined && w.ready === undefined) return { state: 'unknown' };
  return { state: w.desired === 0 ? 'stopped' : (w.ready ?? 0) > 0 ? 'running' : 'pending' };
};

const workloadKey = (namespace: string, kind: string, name: string): string => `${namespace}/${kind}/${name}`;

const workloadResource = (w: KsmWorkloadFacts, parentId: string, context: KsmContext): Promise<Resource> => {
  const type = WORKLOAD_TYPES[w.kind];
  return ksmResource(
    compact({
      type,
      nativeId: syntheticNativeId(resolveType('kubernetes', type).typeKey, `${w.namespace}/${w.name}`),
      local: `${w.namespace}/${w.name}`,
      name: w.name,
      parentId,
      tags: w.tags,
      ...compact<StateRow>(workloadState(w)),
      raw: { metadata: { name: w.name, namespace: w.namespace, labels: w.tags }, spec: compact({ replicas: w.desired }), status: compact({ readyReplicas: w.ready, succeeded: w.succeeded, failed: w.failed, active: w.active }) },
    }),
    context,
  );
};

/** Ids of the emitted workloads by key; ReplicaSets are collapsed into their Deployment and never emitted. */
const workloadIds = async (workloads: readonly KsmWorkloadFacts[], context: KsmContext): Promise<ReadonlyMap<string, string>> =>
  new Map(
    await Promise.all(
      workloads
        .filter((w) => w.kind !== 'ReplicaSet')
        .map(async (w): Promise<[string, string]> => [
          workloadKey(w.namespace, w.kind, w.name),
          await ksmResourceId(WORKLOAD_TYPES[w.kind], syntheticNativeId(resolveType('kubernetes', WORKLOAD_TYPES[w.kind]).typeKey, `${w.namespace}/${w.name}`), context),
        ]),
    ),
  );

/** The emitted controller behind an owner reference (`ReplicaSet` → its `Deployment`), or `undefined`. */
const controllerKey = (namespace: string, owner: KsmPodFacts['owner'], objects: KsmObjects, ids: ReadonlyMap<string, string>): string | undefined => {
  if (owner === undefined) return undefined;
  if (owner.kind === 'ReplicaSet') {
    const rs = objects.workloads.find((w) => w.kind === 'ReplicaSet' && w.namespace === namespace && w.name === owner.name);
    const deployment = rs?.owner?.kind === 'Deployment' ? rs.owner.name : owner.name.replace(RS_SUFFIX, '');
    const key = workloadKey(namespace, 'Deployment', deployment);
    return ids.has(key) ? key : undefined;
  }
  const key = workloadKey(namespace, owner.kind, owner.name);
  return ids.has(key) ? key : undefined;
};

interface PodRow {
  readonly resource: Resource;
  readonly containers: readonly Resource[];
  readonly relationships: readonly Relationship[];
}

const inferred = (type: 'runs_on' | 'member_of', from: string, to: string): Relationship =>
  Object.freeze({ key: relationshipKey(type, from, to), type, from, to, confidence: 'inferred', source: 'otel' });

const podResource = (pod: KsmPodFacts, parentId: string, zone: string | undefined, context: KsmContext): Promise<Resource> =>
  ksmResource(
    compact({
      type: POD_TYPE,
      nativeId: pod.uid ?? syntheticNativeId(resolveType('kubernetes', POD_TYPE).typeKey, `${pod.namespace}/${pod.name}`),
      local: `${pod.namespace}/${pod.name}`,
      name: pod.name,
      parentId,
      tags: pod.tags,
      zone,
      state: (pod.phase === undefined ? undefined : POD_STATES[pod.phase]) ?? 'unknown',
      stateRaw: pod.phase,
      akas: pod.podIp === undefined ? [] : [pod.podIp],
      network: { privateIps: pod.podIp === undefined ? [] : [pod.podIp], publicIps: [], dnsNames: [] },
      raw: {
        metadata: compact({ name: pod.name, namespace: pod.namespace, uid: pod.uid, labels: pod.tags }),
        spec: compact({ nodeName: pod.node, containers: pod.containers.map((c) => compact({ name: c.name, image: c.image })) }),
        status: compact({ phase: pod.phase, podIP: pod.podIp, hostIP: pod.hostIp, containerStatuses: pod.containers.map((c) => compact({ name: c.name, image: c.image, containerID: c.containerId })) }),
      },
    }),
    context,
  );

const containerResources = (pod: KsmPodFacts, parent: Resource, context: KsmContext): Promise<Resource[]> =>
  Promise.all(
    pod.containers.map((c) =>
      ksmResource(
        compact({
          type: CONTAINER_TYPE,
          nativeId: `${parent.nativeId}/${c.name}`,
          local: `${pod.namespace}/${pod.name}/${c.name}`,
          name: c.name,
          parentId: parent.id,
          zone: parent.scope.zone,
          state: c.state === 'running' ? 'running' : c.state === 'terminated' ? 'terminated' : c.state === 'waiting' ? 'pending' : 'unknown',
          stateRaw: c.state,
          akas: c.containerId === undefined ? [] : [c.containerId],
          raw: compact({ name: c.name, image: c.image, containerID: c.containerId, state: c.state }),
        }),
        context,
      ),
    ),
  );

interface TreeIndex {
  readonly objects: KsmObjects;
  readonly nodeIds: ReadonlyMap<string, string>;
  readonly nodeZones: ReadonlyMap<string, string | undefined>;
  readonly namespaceIds: ReadonlyMap<string, string>;
  readonly workloadIds: ReadonlyMap<string, string>;
}

const podRow = async (pod: KsmPodFacts, index: TreeIndex, context: KsmContext): Promise<PodRow | undefined> => {
  const namespaceId = index.namespaceIds.get(pod.namespace);
  if (namespaceId === undefined) return undefined;
  const owner = controllerKey(pod.namespace, pod.owner, index.objects, index.workloadIds);
  const ownerId = owner === undefined ? undefined : index.workloadIds.get(owner);
  const nodeId = pod.node === undefined ? undefined : index.nodeIds.get(pod.node);
  const resource = await podResource(pod, ownerId ?? namespaceId, pod.node === undefined ? undefined : index.nodeZones.get(pod.node), context);
  return {
    resource,
    containers: await containerResources(pod, resource, context),
    relationships: [
      ...(nodeId === undefined ? [] : [inferred('runs_on', resource.id, nodeId)]),
      ...(ownerId === undefined ? [] : [inferred('member_of', resource.id, ownerId)]),
    ],
  };
};

const namespaceNames = (objects: KsmObjects): readonly string[] =>
  [...new Set([...objects.namespaces.map((n) => n.name), ...objects.workloads.map((w) => w.namespace), ...objects.pods.map((p) => p.namespace)])].sort();

const workloadParent = (w: KsmWorkloadFacts, index: TreeIndex): string | undefined => {
  const owner = w.kind === 'Job' && w.owner?.kind === 'CronJob' ? index.workloadIds.get(workloadKey(w.namespace, 'CronJob', w.owner.name)) : undefined;
  return owner ?? index.namespaceIds.get(w.namespace);
};

const degradationsOf = (objects: KsmObjects, cluster: KsmClusterIdentity, pods: readonly Resource[]): readonly KsmDegradation[] =>
  Object.freeze([
    ...(cluster.synthetic ? (['cluster-identity'] as const) : []),
    ...(pods.some((p) => isSyntheticNativeId(p.nativeId)) ? (['pod-uid'] as const) : []),
    ...(objects.nodes.length === 0 ? (['no-nodes'] as const) : []),
  ]);

/**
 * Builds the synthetic tree of one cluster from its KSM samples. Rows carry
 * `provenance.source: 'otel'`; every edge is `inferred`. The samples are
 * never modified and the result is deterministic for a given input.
 */
export const buildKsmTree = async (samples: readonly KsmSample[], options: KsmTreeOptions): Promise<KsmTree> => {
  const objects = groupKsmSamples(samples);
  const cluster = clusterIdentityOf(objects, options);
  const context: KsmContext = { clusterUid: cluster.uid, observedAt: options.observedAt };
  const root = await ksmResource(
    { type: CLUSTER_TYPE, nativeId: cluster.uid, local: cluster.name, name: cluster.name, parentId: null, state: 'running', raw: compact({ platform: cluster.platform, region: cluster.region, source: 'kube-state-metrics' }) },
    context,
  );
  const nodes = await Promise.all(objects.nodes.map((node) => nodeResource(node, root.id, context)));
  const namespaces = await Promise.all(namespaceNames(objects).map((name) => namespaceResource(objects.namespaces.find((n) => n.name === name) ?? { name, tags: {} }, root.id, context)));
  const index: TreeIndex = {
    objects,
    nodeIds: new Map(nodes.map((n) => [n.name, n.id])),
    nodeZones: new Map(objects.nodes.map((n) => [n.name, zoneOf(n, providerRefOf(n))])),
    namespaceIds: new Map(namespaces.map((n) => [n.name, n.id])),
    workloadIds: await workloadIds(objects.workloads, context),
  };
  const emitted = objects.workloads.filter((w) => w.kind !== 'ReplicaSet');
  const workloads = await Promise.all(emitted.map((w) => workloadResource(w, workloadParent(w, index) ?? root.id, context)));
  const jobEdges = emitted.flatMap((w) => {
    const owner = w.kind === 'Job' && w.owner?.kind === 'CronJob' ? index.workloadIds.get(workloadKey(w.namespace, 'CronJob', w.owner.name)) : undefined;
    const self = index.workloadIds.get(workloadKey(w.namespace, w.kind, w.name));
    return owner === undefined || self === undefined ? [] : [inferred('member_of', self, owner)];
  });
  const pods = (await Promise.all(objects.pods.map((pod) => podRow(pod, index, context)))).filter((row): row is PodRow => row !== undefined);
  const podResources = pods.map((row) => row.resource);
  return Object.freeze({
    cluster,
    resources: Object.freeze([root, ...nodes, ...namespaces, ...workloads, ...podResources, ...pods.flatMap((row) => row.containers)]),
    relationships: Object.freeze([...jobEdges, ...pods.flatMap((row) => row.relationships)]),
    degraded: degradationsOf(objects, cluster, podResources),
  });
};
