// SPDX-License-Identifier: MIT

/**
 * Per-kind facts and the dispatch that picks the right function.
 *
 * Every function is total: a kind with no entry — a custom resource, a kind
 * added by a newer API server — gets the neutral facts of a config object
 * instead of an exception, which is what "an unknown kind degrades to
 * `kind: 'unknown'`" means in practice.
 */
import { addAkas } from '@mihari/cloudmap';
import type { State } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import { containerFacts, nodeFacts, podFacts } from './facts-node.js';
import { ingressFacts, serviceFacts } from './facts-net.js';
import type { KindFacts, SizeFacts, ZoneLookup } from './facts-types.js';
import { staticFacts } from './facts-types.js';
import { boolAt, compact, numberAt, stringAt } from './json.js';
import { parseStorageGb } from './quantity.js';

export type { KindFacts, NetworkFacts, SizeFacts, ZoneLookup } from './facts-types.js';
export { containerFacts, containerPorts } from './facts-node.js';
export { ingressBackendPort, ingressHosts } from './facts-net.js';

const NAMESPACE_STATES: Readonly<Record<string, State>> = Object.freeze({ Active: 'running', Terminating: 'deleting' });

const namespaceFacts = (namespace: KubeObject): KindFacts => {
  const phase = stringAt(namespace, 'status.phase');
  return compact<KindFacts>({
    state: (phase === undefined ? undefined : NAMESPACE_STATES[phase]) ?? 'unknown',
    stateRaw: phase,
    exposure: 'none',
    akas: [],
  });
};

const workloadFacts = (workload: KubeObject): KindFacts => {
  const desired = numberAt(workload, 'spec.replicas') ?? numberAt(workload, 'status.desiredNumberScheduled');
  const ready = numberAt(workload, 'status.readyReplicas') ?? numberAt(workload, 'status.numberReady') ?? 0;
  return { state: desired === 0 ? 'stopped' : ready > 0 ? 'running' : 'pending', exposure: 'none', akas: [] };
};

const jobFacts = (job: KubeObject): KindFacts => {
  const succeeded = numberAt(job, 'status.succeeded') ?? 0;
  const failed = numberAt(job, 'status.failed') ?? 0;
  const active = numberAt(job, 'status.active') ?? 0;
  if (succeeded > 0) return { state: 'terminated', stateRaw: 'Complete', exposure: 'none', akas: [] };
  if (failed > 0) return { state: 'error', stateRaw: 'Failed', exposure: 'none', akas: [] };
  return active > 0
    ? { state: 'running', stateRaw: 'Active', exposure: 'none', akas: [] }
    : { state: 'pending', exposure: 'none', akas: [] };
};

const cronJobFacts = (cronJob: KubeObject): KindFacts =>
  boolAt(cronJob, 'spec.suspend') === true
    ? { state: 'stopped', stateRaw: 'Suspended', exposure: 'none', akas: [] }
    : { state: 'available', exposure: 'none', akas: [] };

const VOLUME_STATES: Readonly<Record<string, State>> = Object.freeze({
  Bound: 'available',
  Available: 'available',
  Pending: 'pending',
  Released: 'stopped',
  Failed: 'error',
  Lost: 'error',
});

const volumeState = (object: KubeObject): { readonly state: State; readonly stateRaw?: string } => {
  const phase = stringAt(object, 'status.phase');
  return compact<{ state: State; stateRaw?: string }>({
    state: (phase === undefined ? undefined : VOLUME_STATES[phase]) ?? 'unknown',
    stateRaw: phase,
  });
};

const claimFacts = (claim: KubeObject): KindFacts =>
  compact<KindFacts>({
    ...volumeState(claim),
    exposure: 'none',
    size: compact<SizeFacts>({ storageGb: parseStorageGb(stringAt(claim, 'spec.resources.requests.storage')) }),
    akas: [],
  });

/** Handles of the cloud disk behind a PersistentVolume, in the order the drivers set them. */
const VOLUME_HANDLES: readonly string[] = Object.freeze([
  'spec.csi.volumeHandle',
  'spec.awsElasticBlockStore.volumeID',
  'spec.gcePersistentDisk.pdName',
  'spec.azureDisk.diskURI',
]);

const volumeFacts = (volume: KubeObject): KindFacts =>
  compact<KindFacts>({
    ...volumeState(volume),
    exposure: 'none',
    size: compact<SizeFacts>({ storageGb: parseStorageGb(stringAt(volume, 'spec.capacity.storage')) }),
    akas: addAkas([], ...VOLUME_HANDLES.flatMap((path) => (stringAt(volume, path) === undefined ? [] : [stringAt(volume, path) as string]))),
  });

const WORKLOAD_KEYS: ReadonlySet<string> = new Set(['apps/Deployment', 'apps/StatefulSet', 'apps/DaemonSet', 'apps/ReplicaSet', 'core/ReplicationController']);

/**
 * The facts of one object.
 *
 * @param typeKey - version-less `group/Kind` (`core/Pod`), so an API-version bump never changes the branch.
 * @param object - the pruned object.
 * @param zones - the zone of every node, for a pod's placement.
 * @param known - whether the type registry knows the type; an unknown type has no lifecycle to report.
 * @returns the facts; never throws.
 */
export const factsFor = (typeKey: string, object: KubeObject, zones: ZoneLookup, known: boolean): KindFacts => {
  if (typeKey === 'core/Node') return nodeFacts(object);
  if (typeKey === 'core/Pod') return podFacts(object, zones);
  if (typeKey === 'core/Service') return serviceFacts(object);
  if (typeKey === 'networking.k8s.io/Ingress') return ingressFacts(object);
  if (typeKey === 'core/Namespace') return namespaceFacts(object);
  if (WORKLOAD_KEYS.has(typeKey)) return workloadFacts(object);
  if (typeKey === 'batch/Job') return jobFacts(object);
  if (typeKey === 'batch/CronJob') return cronJobFacts(object);
  if (typeKey === 'core/PersistentVolumeClaim') return claimFacts(object);
  if (typeKey === 'core/PersistentVolume') return volumeFacts(object);
  return staticFacts(known ? 'available' : 'unknown');
};
