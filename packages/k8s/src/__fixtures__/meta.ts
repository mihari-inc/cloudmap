// SPDX-License-Identifier: MIT

/** Identity helpers of the hand-written cluster: UIDs, `metadata` and owner references. */
import type { ObjectMeta, OwnerReference } from '../api-types.js';
import { annotations, managedFields } from './planted.js';

/** UID of the `kube-system` namespace: the stable identity of the cluster. */
export const CLUSTER_UID = '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c';

const uid = (n: number): string => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`;

export interface MetaSpec {
  readonly namespace?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly owners?: readonly OwnerReference[];
}

export const meta = (name: string, id: string, spec: MetaSpec = {}): ObjectMeta => ({
  name,
  uid: id,
  creationTimestamp: '2026-08-01T10:00:00Z',
  resourceVersion: '1042',
  annotations,
  managedFields,
  ...(spec.namespace === undefined ? {} : { namespace: spec.namespace }),
  ...(spec.labels === undefined ? {} : { labels: spec.labels }),
  ...(spec.owners === undefined ? {} : { ownerReferences: spec.owners }),
});

export const owner = (apiVersion: string, kind: string, name: string, id: string): OwnerReference => ({
  apiVersion,
  kind,
  name,
  uid: id,
  controller: true,
  blockOwnerDeletion: true,
});

/** UIDs of every fixture object, so tests reference them without repeating strings. */
export const UID = Object.freeze({
  kubeSystem: CLUSTER_UID,
  shop: uid(1),
  ops: uid(2),
  nodeA: uid(3),
  nodeB: uid(4),
  webDeployment: uid(5),
  webReplicaSet: uid(6),
  webPod: uid(7),
  webService: uid(8),
  webIngress: uid(9),
  webSlice: uid(10),
  webClaim: uid(11),
  webPolicy: uid(12),
  dbStatefulSet: uid(13),
  dbPod: uid(14),
  dbService: uid(15),
  agentDaemonSet: uid(16),
  agentPod: uid(17),
  backupCronJob: uid(18),
  backupJob: uid(19),
  backupPod: uid(20),
  volume: uid(21),
  storageClass: uid(22),
  ingressClass: uid(23),
  widget: uid(24),
});

