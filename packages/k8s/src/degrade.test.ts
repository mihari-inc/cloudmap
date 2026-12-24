// SPDX-License-Identifier: MIT
import { isCloudmapError } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { CLUSTER_UID, clusterObjects, namespaces } from './__fixtures__/cluster.js';
import type { KubeObject } from './api-types.js';
import { factsFor } from './facts.js';
import { clusterIdentity } from './identity.js';
import { newNormalizeContext, normalizeObject } from './normalize.js';
import { pruneObject } from './prune.js';
import { apiVersionOf, listPathOf, WATCHED_RESOURCES } from './resources.js';
import { buildSnapshot } from './snapshot.js';
import { createObjectStore } from './store.js';

const identity = clusterIdentity(clusterObjects, { name: 'shop-eu' });
const zones = { zoneByNode: new Map<string, string>() };
const facts = (typeKey: string, object: KubeObject): ReturnType<typeof factsFor> => factsFor(typeKey, object, zones, true);

describe('degradation on incomplete objects', () => {
  it('emits nothing for an object with no kind or no uid', async () => {
    const context = await newNormalizeContext(identity, [], '2026-09-09T09:00:00.000Z');
    expect(await normalizeObject({ metadata: { uid: 'u' } }, context)).toEqual([]);
    expect(await normalizeObject({ apiVersion: 'v1', kind: 'Pod' }, context)).toEqual([]);
  });

  it('prunes an object that has no metadata at all', () => {
    expect(pruneObject({ apiVersion: 'v1', kind: 'Pod' })).toEqual({ apiVersion: 'v1', kind: 'Pod' });
    expect(pruneObject({})).toEqual({});
  });

  it('reads a node with no conditions and no addresses as unknown', () => {
    const node = facts('core/Node', { apiVersion: 'v1', kind: 'Node' });
    expect(node).toMatchObject({ state: 'unknown', stateRaw: 'Unknown', exposure: 'none' });
    expect(node.network).toEqual({ privateIps: [], publicIps: [], dnsNames: [] });
  });

  it('reads a cordoned node as stopped and a NotReady node as error', () => {
    const conditions = (status: string): KubeObject => ({
      apiVersion: 'v1',
      kind: 'Node',
      status: { conditions: [{ type: 'Ready', status }] },
    });
    expect(facts('core/Node', { ...conditions('True'), spec: { unschedulable: true } }).state).toBe('stopped');
    expect(facts('core/Node', conditions('False')).state).toBe('error');
  });

  it('reads a headless and an ExternalName service without inventing addresses', () => {
    const headless = facts('core/Service', { apiVersion: 'v1', kind: 'Service', spec: { clusterIP: 'None', type: 'ClusterIP' } });
    expect(headless.network?.privateIps).toEqual([]);
    expect(headless.exposure).toBe('internal');
    const external = facts('core/Service', {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: 'db', namespace: 'ops' },
      spec: { type: 'ExternalName', externalName: 'db.example.com' },
    });
    expect(external.network?.dnsNames).toEqual(['db.ops.svc.cluster.local', 'db.example.com']);
  });

  it('keeps an internal LoadBalancer internal', () => {
    const service: KubeObject = {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: 'db', namespace: 'ops', annotations: { 'service.beta.kubernetes.io/aws-load-balancer-internal': 'true' } },
      spec: { type: 'LoadBalancer' },
    };
    expect(facts('core/Service', service).exposure).toBe('internal');
  });

  it('reads an ingress with no load balancer yet as pending', () => {
    expect(facts('networking.k8s.io/Ingress', { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress' }).state).toBe('pending');
  });

  it('reads job and cronjob lifecycles', () => {
    const job = (status: Record<string, unknown>): KubeObject => ({ apiVersion: 'batch/v1', kind: 'Job', status });
    expect(facts('batch/Job', job({ failed: 1 })).state).toBe('error');
    expect(facts('batch/Job', job({ active: 1 })).state).toBe('running');
    expect(facts('batch/Job', job({})).state).toBe('pending');
    expect(facts('batch/CronJob', { apiVersion: 'batch/v1', kind: 'CronJob', spec: { suspend: true } }).state).toBe('stopped');
  });

  it('reads a scaled-to-zero workload as stopped and a pending one as pending', () => {
    const workload = (spec: Record<string, unknown>, status: Record<string, unknown>): KubeObject => ({ apiVersion: 'apps/v1', kind: 'Deployment', spec, status });
    expect(facts('apps/Deployment', workload({ replicas: 0 }, {})).state).toBe('stopped');
    expect(facts('apps/Deployment', workload({ replicas: 3 }, { readyReplicas: 0 })).state).toBe('pending');
  });

  it('reads an in-tree volume handle as an alias', () => {
    const volume: KubeObject = {
      apiVersion: 'v1',
      kind: 'PersistentVolume',
      spec: { awsElasticBlockStore: { volumeID: 'vol-0123456789abcdef0' }, capacity: { storage: '8Gi' } },
      status: { phase: 'Released' },
    };
    const derived = facts('core/PersistentVolume', volume);
    expect(derived.akas).toEqual(['vol-0123456789abcdef0']);
    expect(derived).toMatchObject({ state: 'stopped', stateRaw: 'Released', size: { storageGb: 8 } });
  });

  it('ignores a watch event for an object with no uid', () => {
    const store = createObjectStore();
    expect(store.apply({ type: 'ADDED', object: { apiVersion: 'v1', kind: 'Pod' } })).toBe(false);
    expect(store.apply({ type: 'DELETED', object: { apiVersion: 'v1', kind: 'Pod', metadata: { uid: 'never-seen' } } })).toBe(false);
    expect(store.stats()).toEqual({ objects: 0, events: 2, changed: 0, dropped: 0 });
  });

  it('refuses to build a snapshot without the identity namespace', async () => {
    const thrown = await buildSnapshot([], {}).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isCloudmapError(thrown)).toBe(true);
  });

  it('still builds a snapshot when only the identity namespace is known', async () => {
    const snapshot = await buildSnapshot(namespaces.map(pruneObject), { observedAt: '2026-09-09T09:00:00.000Z' });
    expect(snapshot.scopes[0]?.externalId).toBe(CLUSTER_UID);
    expect(snapshot.relationships).toEqual([]);
    expect(snapshot.resources).toHaveLength(4);
  });

  it('builds the API paths of the watched set', () => {
    expect(apiVersionOf(WATCHED_RESOURCES[0] as never)).toBe('v1');
    expect(listPathOf(WATCHED_RESOURCES[0] as never)).toBe('/api/v1/namespaces');
    const deployments = WATCHED_RESOURCES.find((resource) => resource.plural === 'deployments');
    expect(apiVersionOf(deployments as never)).toBe('apps/v1');
    expect(listPathOf(deployments as never)).toBe('/apis/apps/v1/deployments');
  });
});
