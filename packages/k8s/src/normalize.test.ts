// SPDX-License-Identifier: MIT
import { ResourceSchema, resourceId, typeKeyOf } from '@mihari/cloudmap';
import type { Resource } from '@mihari/cloudmap';
import { beforeAll, describe, expect, it } from 'vitest';

import { CLUSTER_UID, UID, clusterObjects, dbService, webEndpointSlice, webPod, webService, widget } from './__fixtures__/cluster.js';
import { PLANTED_MARKERS } from './__fixtures__/planted.js';
import { clusterIdentity } from './identity.js';
import { pruneObject } from './prune.js';
import { clusterResource, newNormalizeContext, normalizeObject } from './normalize.js';

const identity = clusterIdentity(clusterObjects, { name: 'shop-eu' });
const pruned = clusterObjects.map(pruneObject);

let context: Awaited<ReturnType<typeof newNormalizeContext>>;
let all: readonly Resource[] = [];

const normalize = async (object: Parameters<typeof pruneObject>[0]): Promise<readonly Resource[]> =>
  normalizeObject(pruneObject(object), context);

beforeAll(async () => {
  context = await newNormalizeContext(identity, pruned, '2026-09-09T09:00:00.000Z');
  const batches = await Promise.all(clusterObjects.map(normalize));
  all = [await clusterResource(context), ...batches.flat()];
});

const byNativeId = (id: string): Resource | undefined => all.find((resource) => resource.nativeId === id);

describe('normalizeObject', () => {
  it('emits resources the core model validates', () => {
    expect(all.length).toBeGreaterThan(20);
    for (const resource of all) expect(ResourceSchema.safeParse(resource).success).toBe(true);
  });

  it('derives ids with the engine recipe and keeps the verbatim type', async () => {
    const pod = byNativeId(UID.webPod);
    expect(pod?.type).toBe('v1/Pod');
    expect(pod?.kind).toBe('k8s_pod');
    expect(pod?.id).toBe(await resourceId('kubernetes', typeKeyOf('kubernetes', 'v1/Pod'), CLUSTER_UID, UID.webPod));
    expect(pod?.urn).toBe(`cm:kubernetes:${CLUSTER_UID}:global:v1/Pod:shop/web-7d9f8c6b5-x2k9q`);
  });

  it('makes the cluster itself the scope root', async () => {
    const cluster = await clusterResource(context);
    expect(cluster).toMatchObject({ type: 'cm::Cluster', kind: 'container_cluster', nativeId: CLUSTER_UID, parentId: null });
    expect(cluster.scope.account).toBe(CLUSTER_UID);
  });

  it('changes the hash of the cluster with its name, which no other field of its record tells', async () => {
    const named = await clusterResource({ ...context, cluster: { ...context.cluster, name: 'shop-eu' } });
    const renamed = await clusterResource({ ...context, cluster: { ...context.cluster, name: 'shop-us' } });
    expect(renamed.id).toBe(named.id);
    expect(renamed.rawHash).not.toBe(named.rawHash);
  });

  it('joins a node to its cloud instance through the providerID', () => {
    const node = byNativeId(UID.nodeA);
    expect(node?.akas).toContain('aws:///eu-west-1a/i-0abc123def456789a');
    expect(node?.akas).toContain('i-0abc123def456789a');
    expect(node?.scope.zone).toBe('eu-west-1a');
    expect(node?.scope.region).toBeUndefined();
    expect(node?.size).toEqual({ cpu: 2, memoryMb: expect.closeTo(3870.2, 1) as unknown as number });
    expect(node?.network?.privateIps).toEqual(['10.0.1.10']);
    expect(node?.state).toBe('running');
  });

  it('places a pod in the zone of the node it runs on and sums its requests', () => {
    const pod = byNativeId(UID.webPod);
    expect(pod?.scope.zone).toBe('eu-west-1a');
    expect(pod?.size).toEqual({ cpu: 1, memoryMb: 1024 });
    expect(pod?.network?.privateIps).toEqual(['10.244.1.17']);
    expect(pod?.network?.ports).toEqual([8080, 15_000]);
    expect(pod?.state).toBe('running');
    expect(pod?.stateRaw).toBe('Running');
  });

  it('emits one container per pod container, parented by the pod', async () => {
    const [pod, ...containers] = await normalize(webPod);
    expect(containers.map((container) => container.name)).toEqual(['web', 'sidecar']);
    expect(containers.map((container) => container.parentId)).toEqual([pod?.id, pod?.id]);
    expect(containers[0]?.type).toBe('cm::Container');
    expect(containers[0]?.nativeId).toBe(`${UID.webPod}/web`);
    expect(containers[0]?.akas).toContain('containerd://9f8e7d6c');
  });

  it('exposes the network facts of a LoadBalancer service', async () => {
    const [service] = await normalize(dbService);
    expect(service?.exposure).toBe('public');
    expect(service?.network).toEqual({
      privateIps: ['10.96.44.55'],
      publicIps: ['52.18.1.2'],
      dnsNames: ['db.ops.svc.cluster.local', 'a1b2c3d4-123456789.eu-west-1.elb.amazonaws.com'],
      ports: [5432],
    });
    expect(service?.akas).toContain('a1b2c3d4-123456789.eu-west-1.elb.amazonaws.com');
    expect(service?.akas).toContain('52.18.1.2');
  });

  it('keeps a ClusterIP service internal', async () => {
    const [service] = await normalize(webService);
    expect(service?.exposure).toBe('internal');
    expect(service?.network?.publicIps).toEqual([]);
  });

  it('degrades an unknown kind to kind unknown without throwing', async () => {
    const [resource] = await normalize(widget);
    expect(resource).toMatchObject({ type: 'example.com/v1/Widget', kind: 'unknown', category: 'unknown', service: 'example.com' });
    expect(resource?.state).toBe('unknown');
    expect(resource?.parentId).toBe(byNativeId(UID.shop)?.id);
  });

  it('emits no node for an EndpointSlice: it only carries edges', async () => {
    expect(await normalize(webEndpointSlice)).toEqual([]);
  });

  it('never leaks a planted secret into a resource', () => {
    const json = JSON.stringify(all);
    for (const marker of PLANTED_MARKERS) expect(json).not.toContain(marker);
  });
});
