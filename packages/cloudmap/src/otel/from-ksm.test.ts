// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ResourceSchema } from '../model/resource.js';
import type { Resource } from '../model/resource.js';
import { RelationshipSchema } from '../model/relationship.js';
import type { KsmSample, KsmTree } from './from-ksm.js';
import { KSM_METRIC_FAMILIES, buildKsmTree, ksmSampleFromMetric, parseNodeProviderId } from './from-ksm.js';

const FIXTURE = fileURLToPath(new URL('../../../../fixtures/ksm/shop-eu.json', import.meta.url));
const samples = (JSON.parse(readFileSync(FIXTURE, 'utf8')) as { samples: KsmSample[] }).samples;

const CLUSTER_UID = '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c';
const OBSERVED_AT = '2026-09-13T08:00:00.000Z';
/** Ids of the same objects in fixtures/snapshots/k8s-cluster.json (a real API scan of the same cluster). */
const CLUSTER = 'qohcc5ii7ucn3kjvfho7fhqgzi';
const POD = 'ea62cp2achibxr65m3zfjn5ug7';
const CONTAINER = 'e3g7yy3otcltpuk2ln26ieods3';
const NODE_1 = 'ip-10-0-1-10.eu-west-1.compute.internal';
const NODE_2 = 'ip-10-0-2-20.eu-west-1.compute.internal';

const byName = (tree: KsmTree, type: string, name: string): Resource | undefined => tree.resources.find((r) => r.type === type && r.name === name);
const parentOf = (tree: KsmTree, r: Resource | undefined): Resource | undefined => tree.resources.find((x) => x.id === r?.parentId);

describe('buildKsmTree', () => {
  const treeP = buildKsmTree(samples, { observedAt: OBSERVED_AT, clusterUid: CLUSTER_UID, clusterName: 'shop-eu' });

  it('roots the tree at a cm::Cluster whose id equals the real scan when the cluster uid is known', async () => {
    const tree = await treeP;
    const cluster = tree.resources.find((r) => r.type === 'cm::Cluster');
    expect(cluster).toMatchObject({ id: CLUSTER, nativeId: CLUSTER_UID, name: 'shop-eu', kind: 'container_cluster', parentId: null, provider: 'kubernetes' });
    expect(cluster?.provenance).toEqual({ source: 'otel', observedAt: OBSERVED_AT });
    expect(cluster?.scope).toEqual({ provider: 'kubernetes', account: CLUSTER_UID });
    expect(tree.cluster).toEqual({ uid: CLUSTER_UID, name: 'shop-eu', platform: 'eks', cloud: 'aws', region: 'eu-west-1', synthetic: false });
    expect(tree.degraded).not.toContain('cluster-identity');
  });

  it('parses provider_id into platform, region and zone and keeps every cross-system alias on the node', async () => {
    const tree = await treeP;
    const node = byName(tree, 'v1/Node', NODE_1);
    expect(node).toMatchObject({ kind: 'k8s_node', state: 'running', stateRaw: 'Ready' });
    expect(parentOf(tree, node)?.type).toBe('cm::Cluster');
    expect(node?.scope).toEqual({ provider: 'kubernetes', account: CLUSTER_UID, zone: 'eu-west-1a' });
    expect(node?.akas).toEqual(['aws:///eu-west-1a/i-0abc123def456789a', 'i-0abc123def456789a', '10.0.1.10', 'ec2a1b2c-3d4e-5f60-7182-93a4b5c6d7e8']);
    expect(node?.tags).toEqual({ 'topology.kubernetes.io/zone': 'eu-west-1a', 'topology.kubernetes.io/region': 'eu-west-1', 'eks.amazonaws.com/nodegroup': 'general' });
    expect(node?.network).toEqual({ privateIps: ['10.0.1.10'], publicIps: [], dnsNames: [NODE_1] });
    expect(node?.size).toEqual({ cpu: 1.93, memoryMb: 3456 });
    const notReady = byName(tree, 'v1/Node', NODE_2);
    expect(notReady).toMatchObject({ state: 'error', stateRaw: 'NotReady' });
    expect(notReady?.scope.zone).toBe('eu-west-1b');
  });

  it('places namespaces under the cluster with their phase', async () => {
    const tree = await treeP;
    const shop = byName(tree, 'v1/Namespace', 'shop');
    expect(shop).toMatchObject({ kind: 'k8s_namespace', state: 'running', stateRaw: 'Active' });
    expect(parentOf(tree, shop)?.type).toBe('cm::Cluster');
    expect(byName(tree, 'v1/Namespace', 'kube-system')).toBeDefined();
  });

  it('builds one workload per KSM family under its namespace, with de-sanitised labels as tags', async () => {
    const tree = await treeP;
    const web = byName(tree, 'apps/v1/Deployment', 'web');
    expect(web).toMatchObject({ kind: 'k8s_workload', tags: { 'app.kubernetes.io/name': 'web', 'app.kubernetes.io/part-of': 'shop' } });
    expect(parentOf(tree, web)?.name).toBe('shop');
    expect(byName(tree, 'apps/v1/StatefulSet', 'redis')).toBeDefined();
    expect(parentOf(tree, byName(tree, 'apps/v1/DaemonSet', 'kube-proxy'))?.name).toBe('kube-system');
    const cronjob = byName(tree, 'batch/v1/CronJob', 'nightly-report');
    const job = byName(tree, 'batch/v1/Job', 'nightly-report-29012345');
    expect(cronjob).toBeDefined();
    expect(parentOf(tree, job)?.id).toBe(cronjob?.id);
  });

  it('gives a pod with a uid label the id of the real scan and collapses its ReplicaSet owner into the Deployment', async () => {
    const tree = await treeP;
    const pod = byName(tree, 'v1/Pod', 'web-7d9f8c6b5-x2k9q');
    expect(pod).toMatchObject({ id: POD, nativeId: '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', kind: 'k8s_pod', state: 'running', stateRaw: 'Running' });
    expect(parentOf(tree, pod)?.id).toBe(byName(tree, 'apps/v1/Deployment', 'web')?.id);
    expect(pod?.scope.zone).toBe('eu-west-1a');
    expect(pod?.akas).toEqual(['10.244.1.17']);
    expect(pod?.network).toEqual({ privateIps: ['10.244.1.17'], publicIps: [], dnsNames: [] });
  });

  it('parents the other pods on their controller, or on the namespace when they have none, and flags missing uids', async () => {
    const tree = await treeP;
    expect(parentOf(tree, byName(tree, 'v1/Pod', 'redis-0'))?.type).toBe('apps/v1/StatefulSet');
    expect(parentOf(tree, byName(tree, 'v1/Pod', 'nightly-report-29012345-abcde'))?.type).toBe('batch/v1/Job');
    expect(parentOf(tree, byName(tree, 'v1/Pod', 'kube-proxy-a1b2c'))?.type).toBe('apps/v1/DaemonSet');
    expect(parentOf(tree, byName(tree, 'v1/Pod', 'debug-shell'))?.type).toBe('v1/Namespace');
    expect(byName(tree, 'v1/Pod', 'redis-0')?.nativeId).toMatch(/^ksm:/);
    expect(byName(tree, 'v1/Pod', 'nightly-report-29012345-abcde')).toMatchObject({ state: 'terminated', stateRaw: 'Succeeded' });
    expect(tree.degraded).toContain('pod-uid');
  });

  it('builds cm::Container rows under their pod with the runtime id as an aka (same id as the real scan)', async () => {
    const tree = await treeP;
    const container = tree.resources.find((r) => r.type === 'cm::Container');
    expect(container).toMatchObject({ id: CONTAINER, name: 'web', kind: 'container', parentId: POD });
    expect(container?.akas).toEqual(['containerd://9f8e7d6c5b4a39281706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b0a']);
  });

  it('emits runs_on and member_of edges only, all inferred and sourced otel, never a contains edge', async () => {
    const tree = await treeP;
    const node1 = byName(tree, 'v1/Node', NODE_1);
    const web = byName(tree, 'apps/v1/Deployment', 'web');
    expect(tree.relationships.map((r) => `${r.type}|${r.confidence}|${r.source}`).every((s) => s.endsWith('|inferred|otel'))).toBe(true);
    expect(new Set(tree.relationships.map((r) => r.type))).toEqual(new Set(['runs_on', 'member_of']));
    expect(tree.relationships).toContainEqual(expect.objectContaining({ type: 'runs_on', from: POD, to: node1?.id }));
    expect(tree.relationships).toContainEqual(expect.objectContaining({ type: 'member_of', from: POD, to: web?.id }));
    expect(tree.relationships.filter((r) => r.type === 'runs_on')).toHaveLength(5);
    for (const rel of tree.relationships) expect(RelationshipSchema.safeParse(rel).success).toBe(true);
  });

  it('ignores samples that are not kube-state-metrics object families and produces a valid, acyclic tree', async () => {
    const tree = await treeP;
    expect(tree.resources.some((r) => r.name === 'web' && r.type === 'v1/Service')).toBe(false);
    const ids = new Set(tree.resources.map((r) => r.id));
    expect(ids.size).toBe(tree.resources.length);
    for (const r of tree.resources) {
      expect(ResourceSchema.safeParse(r).success, `${r.type} ${r.name}`).toBe(true);
      if (r.parentId !== null) expect(ids.has(r.parentId)).toBe(true);
    }
    expect(tree.resources.filter((r) => r.parentId === null)).toHaveLength(1);
  });

  it('is deterministic and never mutates its input', async () => {
    const before = structuredClone(samples);
    const again = await buildKsmTree(samples, { observedAt: OBSERVED_AT, clusterUid: CLUSTER_UID, clusterName: 'shop-eu' });
    expect(again).toEqual(await treeP);
    expect(samples).toEqual(before);
  });

  it('falls back to a synthetic cluster identity from the cluster tag and marks the tree degraded', async () => {
    const tree = await buildKsmTree(samples, { observedAt: OBSERVED_AT });
    expect(tree.cluster).toMatchObject({ uid: 'ksm:cm::Cluster/shop-eu', name: 'shop-eu', platform: 'eks', synthetic: true });
    expect(tree.degraded).toContain('cluster-identity');
    expect(tree.resources.find((r) => r.type === 'cm::Cluster')?.id).not.toBe(CLUSTER);
    expect(byName(tree, 'v1/Pod', 'web-7d9f8c6b5-x2k9q')?.id).not.toBe(POD);
  });

  it('returns an empty tree (cluster only, degraded) for no samples', async () => {
    const tree = await buildKsmTree([], { observedAt: OBSERVED_AT, clusterUid: CLUSTER_UID });
    expect(tree.resources.map((r) => r.type)).toEqual(['cm::Cluster']);
    expect(tree.relationships).toEqual([]);
    expect(tree.degraded).toEqual(expect.arrayContaining(['no-nodes']));
    expect(tree.cluster.platform).toBe('kubernetes');
  });
});

describe('ksmSampleFromMetric', () => {
  it('adapts a metric sample (metricName, attributes, value) into a KSM sample', () => {
    expect(ksmSampleFromMetric({ metricName: 'kube_pod_info', attributes: { pod: 'p', namespace: 'n' }, value: 1 })).toEqual({ metricName: 'kube_pod_info', labels: { pod: 'p', namespace: 'n' }, value: 1 });
    expect(ksmSampleFromMetric({ metricName: 'kube_pod_info', value: 1 })).toEqual({ metricName: 'kube_pod_info', labels: {}, value: 1 });
  });

  it('documents the metric families the builder reads (the chart allowlist is a superset)', () => {
    expect(KSM_METRIC_FAMILIES).toEqual(expect.arrayContaining(['kube_node_info', 'kube_namespace_status_phase', 'kube_pod_info', 'kube_pod_owner', 'kube_pod_container_info', 'kube_deployment_spec_replicas', 'kube_job_owner']));
  });
});

describe('parseNodeProviderId', () => {
  it('parses the documented forms and never throws', () => {
    expect(parseNodeProviderId('aws:///eu-west-1a/i-0abc')).toEqual({ cloud: 'aws', instanceId: 'i-0abc', zone: 'eu-west-1a', region: 'eu-west-1', akas: ['aws:///eu-west-1a/i-0abc', 'i-0abc'] });
    expect(parseNodeProviderId('aws:////i-0abc')).toEqual({ cloud: 'aws', instanceId: 'i-0abc', akas: ['aws:////i-0abc', 'i-0abc'] });
    expect(parseNodeProviderId('gce://proj/europe-west1-b/gke-node-1')).toEqual({ cloud: 'gcp', instanceId: 'gke-node-1', zone: 'europe-west1-b', region: 'europe-west1', project: 'proj', akas: ['gce://proj/europe-west1-b/gke-node-1', 'gke-node-1'] });
    expect(parseNodeProviderId('azure:///subscriptions/SUB/resourceGroups/rg/providers/Microsoft.Compute/virtualMachineScaleSets/vmss/virtualMachines/0')).toEqual({
      cloud: 'azure',
      instanceId: '/subscriptions/sub/resourcegroups/rg/providers/microsoft.compute/virtualmachinescalesets/vmss/virtualmachines/0',
      subscription: 'sub',
      akas: ['azure:///subscriptions/SUB/resourceGroups/rg/providers/Microsoft.Compute/virtualMachineScaleSets/vmss/virtualMachines/0', '/subscriptions/sub/resourcegroups/rg/providers/microsoft.compute/virtualmachinescalesets/vmss/virtualmachines/0'],
    });
    expect(parseNodeProviderId('kind://docker/kind/kind-control-plane')).toEqual({ cloud: 'unknown', akas: ['kind://docker/kind/kind-control-plane'] });
    expect(parseNodeProviderId('')).toBeUndefined();
    expect(parseNodeProviderId('aws:///')).toBeUndefined();
  });
});
