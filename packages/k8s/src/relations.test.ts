// SPDX-License-Identifier: MIT
import { RelationshipSchema } from '@mihari/cloudmap';
import type { Relationship } from '@mihari/cloudmap';
import { beforeAll, describe, expect, it } from 'vitest';

import { UID, clusterObjects } from './__fixtures__/cluster.js';
import { clusterIdentity } from './identity.js';
import { pruneObject } from './prune.js';
import { buildIndex, deriveRelationships } from './relations.js';

const identity = clusterIdentity(clusterObjects, { name: 'shop-eu' });
const pruned = clusterObjects.map(pruneObject);

let index: Awaited<ReturnType<typeof buildIndex>>;
let edges: readonly Relationship[] = [];

const id = (uid: string): string => index.idByUid.get(uid) ?? uid;
const find = (type: string, from: string, to: string): Relationship | undefined =>
  edges.find((edge) => edge.type === type && edge.from === id(from) && edge.to === id(to));

beforeAll(async () => {
  index = await buildIndex(pruned, identity);
  edges = deriveRelationships(pruned, index);
});

describe('deriveRelationships', () => {
  it('emits edges the core model validates, keyed and de-duplicated', () => {
    for (const edge of edges) expect(RelationshipSchema.safeParse(edge).success).toBe(true);
    expect(new Set(edges.map((edge) => edge.key)).size).toBe(edges.length);
    expect([...edges].map((edge) => edge.key).sort()).toEqual(edges.map((edge) => edge.key));
  });

  it('rebuilds the owner chain with member_of', () => {
    expect(find('member_of', UID.webReplicaSet, UID.webDeployment)).toBeDefined();
    expect(find('member_of', UID.webPod, UID.webReplicaSet)).toBeDefined();
    expect(find('member_of', UID.dbPod, UID.dbStatefulSet)).toBeDefined();
    expect(find('member_of', UID.agentPod, UID.agentDaemonSet)).toBeDefined();
    expect(find('member_of', UID.backupJob, UID.backupCronJob)).toBeDefined();
    expect(find('member_of', UID.backupPod, UID.backupJob)).toBeDefined();
  });

  it('runs a pod on the node it was scheduled on', () => {
    expect(find('runs_on', UID.webPod, UID.nodeA)).toBeDefined();
    expect(find('runs_on', UID.dbPod, UID.nodeB)).toBeDefined();
  });

  it('routes a service to the pods an EndpointSlice confirms', () => {
    expect(find('routes_to', UID.webService, UID.webPod)?.attrs).toEqual({ port: 8080, protocol: 'TCP' });
  });

  it('routes a service to the pods its selector matches when no slice exists', () => {
    expect(find('routes_to', UID.dbService, UID.dbPod)?.attrs).toEqual({ port: 5432, protocol: 'TCP' });
    expect(find('routes_to', UID.dbService, UID.webPod)).toBeUndefined();
  });

  it('routes an ingress to its backend service and exposes the workload behind it', () => {
    expect(find('routes_to', UID.webIngress, UID.webService)?.attrs).toEqual({ port: 80, path: '/' });
    const exposes = find('exposes', UID.webIngress, UID.webDeployment);
    expect(exposes?.confidence).toBe('inferred');
  });

  it('attaches a pod to its claim and the claim to its volume', () => {
    expect(find('attached_to', UID.webPod, UID.webClaim)).toBeDefined();
    expect(find('attached_to', UID.webClaim, UID.volume)).toBeDefined();
  });

  it('secures the pods a NetworkPolicy selects', () => {
    expect(find('secured_by', UID.webPolicy, UID.webPod)).toBeDefined();
    expect(find('secured_by', UID.webPolicy, UID.dbPod)).toBeUndefined();
  });

  it('never emits an edge whose end is not in the set', () => {
    const known = new Set(index.idByUid.values());
    for (const edge of edges) {
      expect(known.has(edge.from)).toBe(true);
      expect(known.has(edge.to)).toBe(true);
    }
  });

  it('is deterministic and never mutates its input', () => {
    const before = JSON.stringify(pruned);
    expect(deriveRelationships(pruned, index)).toEqual(edges);
    expect(JSON.stringify(pruned)).toBe(before);
  });
});
