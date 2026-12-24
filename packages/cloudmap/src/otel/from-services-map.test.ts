// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildResourceIndex } from '../graph/resource-index.js';
import { loadSnapshotFixture, makeResource } from '../graph/testing.js';
import { RelationshipSchema } from '../model/relationship.js';
import { entitiesFromSpan } from './from-resource-attrs.js';
import { inferServiceEdges, serviceCallsFromSpans, serviceResolverFrom } from './from-services-map.js';
import { linkEntities } from './link-batch.js';

const DEPLOYMENT = '5ux6aczj2gf3d5ijf4dropvlm6';
const REPLICASET = '6xcpfphwhoilobxuvepd2sbrp5';
const ORDERS_DB = 'ordersdbaaaaaaaaaaaaaaaaaa';

describe('serviceCallsFromSpans', () => {
  it('derives caller → callee pairs from peer.service, skipping self-calls and empty values, aggregating requests', () => {
    const calls = serviceCallsFromSpans([
      { service: 'web', attributes: { 'peer.service': 'orders', 'db.system': '' } },
      { service: 'web', attributes: { 'peer.service': 'orders' } },
      { service: 'web', attributes: { 'peer.service': 'web' } },
      { service: 'web', attributes: { 'peer.service': '' } },
      { service: '', attributes: { 'peer.service': 'orders' } },
      { service: 'orders', attributes: { 'peer.service': 'orders-db', 'db.system': 'postgresql' } },
    ]);
    expect(calls).toEqual([
      { from: 'web', to: 'orders', requests: 2, protocol: 'tcp' },
      { from: 'orders', to: 'orders-db', requests: 1, protocol: 'postgresql' },
    ]);
  });

  it('falls back to service.name in the attributes when the service column is empty', () => {
    expect(serviceCallsFromSpans([{ attributes: { 'service.name': 'web', 'peer.service': 'orders', 'rpc.system': 'grpc' } }])).toEqual([
      { from: 'web', to: 'orders', requests: 1, protocol: 'grpc' },
    ]);
  });

  it('returns nothing for rows without a peer', () => {
    expect(serviceCallsFromSpans([{ service: 'web', attributes: { 'http.route': '/x' } }, { service: 'web' }])).toEqual([]);
  });
});

describe('inferServiceEdges', () => {
  const k8s = loadSnapshotFixture('k8s-cluster');
  const ordersDb = makeResource({ id: ORDERS_DB, provider: 'aws', type: 'AWS::RDS::DBInstance', kind: 'database', name: 'orders-db', tags: { service: 'orders-db' } });
  const index = buildResourceIndex([...k8s.resources, ordersDb]);

  it('joins two resolved services into inferred depends_on edges with source otel', () => {
    const resolve = (name: string): readonly string[] => (name === 'web' ? [DEPLOYMENT] : name === 'orders-db' ? [ORDERS_DB] : []);
    const edges = inferServiceEdges([{ from: 'web', to: 'orders-db', requests: 9, protocol: 'postgresql' }], resolve);
    expect(edges).toEqual([
      {
        key: `depends_on|${DEPLOYMENT}|${ORDERS_DB}`,
        type: 'depends_on',
        from: DEPLOYMENT,
        to: ORDERS_DB,
        confidence: 'inferred',
        source: 'otel',
        attrs: { protocol: 'postgresql' },
      },
    ]);
    for (const edge of edges) expect(RelationshipSchema.safeParse(edge).success).toBe(true);
  });

  it('produces no edge when either end is unresolved, never a self edge, and one edge per resource pair', () => {
    const resolve = (name: string): readonly string[] => (name === 'web' || name === 'web-alias' ? [DEPLOYMENT] : []);
    expect(inferServiceEdges([{ from: 'web', to: 'ghost', requests: 1 }], resolve)).toEqual([]);
    expect(inferServiceEdges([{ from: 'web', to: 'web-alias', requests: 1 }], resolve)).toEqual([]);
    const twice = inferServiceEdges(
      [
        { from: 'web', to: 'orders-db', requests: 1 },
        { from: 'web-alias', to: 'orders-db', requests: 1 },
      ],
      (name) => (name === 'orders-db' ? [ORDERS_DB] : resolve(name)),
    );
    expect(twice).toHaveLength(1);
  });

  it('resolves service names through a linked batch (what the app computes once per window)', () => {
    const rows = [
      { service: 'web', attributes: { 'peer.service': 'orders-db', 'db.system': 'postgresql' } },
      { service: 'orders-db', attributes: {} },
    ];
    const batch = linkEntities(rows.flatMap(entitiesFromSpan), index);
    const resolve = serviceResolverFrom(batch);
    expect(resolve('web')).toEqual([DEPLOYMENT, REPLICASET].sort());
    expect(resolve('orders-db')).toEqual([ORDERS_DB]);
    expect(resolve('nobody')).toEqual([]);
    const edges = inferServiceEdges(serviceCallsFromSpans(rows), resolve);
    expect(edges.map((e) => e.key)).toEqual([DEPLOYMENT, REPLICASET].sort().map((id) => `depends_on|${id}|${ORDERS_DB}`));
  });
});
