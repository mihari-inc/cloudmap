// SPDX-License-Identifier: MIT
import { validateSnapshot, verifySnapshotId } from '@mihari/cloudmap';
import type { Resource, Snapshot } from '@mihari/cloudmap';
import { beforeAll, describe, expect, it } from 'vitest';

import { CLUSTER_UID, UID, clusterObjects } from './__fixtures__/cluster.js';
import { PLANTED_MARKERS } from './__fixtures__/planted.js';
import { pruneObject } from './prune.js';
import { buildSnapshot } from './snapshot.js';

let snapshot: Snapshot;

const byNativeId = (nativeId: string): Resource => {
  const found = snapshot.resources.find((resource) => resource.nativeId === nativeId);
  if (found === undefined) throw new Error(`no resource for ${nativeId}`);
  return found;
};

const ancestors = (resource: Resource): string[] => {
  const parent = resource.parentId;
  if (parent === null) return [];
  const next = snapshot.resources.find((candidate) => candidate.id === parent);
  return next === undefined ? [parent] : [next.nativeId, ...ancestors(next)];
};

beforeAll(async () => {
  snapshot = await buildSnapshot(clusterObjects.map(pruneObject), { name: 'shop-eu', observedAt: '2026-09-09T09:00:00.000Z' });
});

describe('buildSnapshot', () => {
  it('is a valid, self-consistent cloudmap snapshot', async () => {
    expect(() => validateSnapshot(snapshot)).not.toThrow();
    expect(await verifySnapshotId(snapshot)).toBe(true);
    expect(snapshot.scopes).toEqual([
      { provider: 'kubernetes', externalId: CLUSTER_UID, name: 'shop-eu', platform: 'eks', region: 'eu-west-1' },
    ]);
    expect(snapshot.stats.resources).toBe(snapshot.resources.length);
  });

  it('contains every collected object exactly once, plus the cluster and the containers', () => {
    const ids = snapshot.resources.map((resource) => resource.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(snapshot.stats.byKind['container']).toBe(5);
    expect(snapshot.stats.byKind['k8s_namespace']).toBe(3);
    expect(snapshot.stats.byKind['k8s_node']).toBe(2);
  });

  it('is a tree: one root, one parent each, no cycle', () => {
    const roots = snapshot.resources.filter((resource) => resource.parentId === null);
    expect(roots.map((root) => root.type)).toEqual(['cm::Cluster']);
    const ids = new Set(snapshot.resources.map((resource) => resource.id));
    for (const resource of snapshot.resources) {
      if (resource.parentId !== null) expect(ids.has(resource.parentId)).toBe(true);
      expect(ancestors(resource).at(-1) ?? resource.nativeId).toBe(CLUSTER_UID);
    }
  });

  it('resolves a pod to its deployment, not to its replicaset alone', () => {
    expect(ancestors(byNativeId(UID.webPod))).toEqual([UID.webReplicaSet, UID.webDeployment, UID.shop, CLUSTER_UID]);
  });

  it('walks cluster → namespace → workload → replicaset → pod → container', () => {
    const container = byNativeId(`${UID.webPod}/web`);
    expect(ancestors(container)).toEqual([UID.webPod, UID.webReplicaSet, UID.webDeployment, UID.shop, CLUSTER_UID]);
    expect(ancestors(byNativeId(UID.dbPod))).toEqual([UID.dbStatefulSet, UID.ops, CLUSTER_UID]);
    expect(ancestors(byNativeId(UID.backupPod))).toEqual([UID.backupJob, UID.backupCronJob, UID.ops, CLUSTER_UID]);
  });

  it('parents namespaces, nodes and cluster-scoped objects on the cluster', () => {
    for (const nativeId of [UID.shop, UID.ops, UID.nodeA, UID.volume, UID.storageClass, UID.ingressClass]) {
      expect(ancestors(byNativeId(nativeId))).toEqual([CLUSTER_UID]);
    }
  });

  it('reports coverage per API group', () => {
    expect(snapshot.coverage.every((row) => row.status === 'ok')).toBe(true);
    expect(snapshot.coverage.map((row) => row.service)).toContain('apps');
  });

  it('never carries a planted secret anywhere in the snapshot', () => {
    const json = JSON.stringify(snapshot);
    for (const marker of PLANTED_MARKERS) expect(json).not.toContain(marker);
    expect(json).not.toContain('managedFields');
  });
});
