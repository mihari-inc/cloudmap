// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildResourceIndex } from '../graph/resource-index.js';
import { loadSnapshotFixture, makeResource } from '../graph/testing.js';
import type { Entity, ExplicitLink } from '../model/entity.js';
import { entitiesFromAttrs } from './from-resource-attrs.js';
import { entityKey, linkEntities } from './link-batch.js';

const k8s = loadSnapshotFixture('k8s-cluster');
const aws = loadSnapshotFixture('aws-small');
const lambda = makeResource({
  id: 'lambdaaaaaaaaaaaaaaaaaaaaa',
  provider: 'aws',
  type: 'AWS::Lambda::Function',
  kind: 'function',
  name: 'checkout-api',
  nativeId: 'arn:aws:lambda:eu-west-1:123456789012:function:checkout-api',
  scope: { provider: 'aws', account: '123456789012', region: 'eu-west-1' },
});
const index = buildResourceIndex([...k8s.resources, ...aws.resources, lambda]);

const CLUSTER = 'qohcc5ii7ucn3kjvfho7fhqgzi';
const NAMESPACE = '5wde6ws5bnqphxdklgjqlu6zdk';
const NODE = 'ibdd6keoqe4nudyenaeapydqg4';
const DEPLOYMENT = '5ux6aczj2gf3d5ijf4dropvlm6';
const REPLICASET = '6xcpfphwhoilobxuvepd2sbrp5';
const POD = 'ea62cp2achibxr65m3zfjn5ug7';
const CONTAINER = 'e3g7yy3otcltpuk2ln26ieods3';
const EC2_WEB1 = '6ypuex6yd2m3vbyu73g3nnxfh5';
const CLUSTER_UID = '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c';
const POD_UID = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
const NODE_UID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const CONTAINER_ID = '9f8e7d6c5b4a39281706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b0a';

const linksFor = (attrs: Readonly<Record<string, string>>): ReadonlyArray<{ type: string; links: readonly { resourceId: string; confidence: string; rule: string }[] }> =>
  linkEntities(entitiesFromAttrs(attrs), index).map((row) => ({ type: row.entity.type, links: row.links }));

describe('linkEntities: every semconv rule, end to end from an attribute map', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly attrs: Readonly<Record<string, string>>; readonly type: string; readonly expected: ReadonlyArray<{ resourceId: string; confidence: string; rule: string }> }> = [
    {
      name: 'cloud.resource_id == nativeId → authoritative',
      attrs: { 'host.id': 'unknown-host', 'cloud.resource_id': 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123def456789a' },
      type: 'host',
      expected: [{ resourceId: EC2_WEB1, confidence: 'authoritative', rule: 'cloud.resource_id' }],
    },
    {
      name: 'host.id ∈ akas → authoritative (the EC2 instance and the node that represents it)',
      attrs: { 'host.id': 'i-0abc123def456789a' },
      type: 'host',
      expected: [
        { resourceId: EC2_WEB1, confidence: 'authoritative', rule: 'host.id' },
        { resourceId: NODE, confidence: 'authoritative', rule: 'host.id' },
      ],
    },
    {
      name: 'k8s.pod.uid == nativeId → authoritative',
      attrs: { 'k8s.pod.uid': POD_UID, 'k8s.pod.name': 'web-7d9f8c6b5-x2k9q', 'k8s.namespace.name': 'shop', 'k8s.cluster.uid': CLUSTER_UID },
      type: 'k8s.pod',
      expected: [{ resourceId: POD, confidence: 'authoritative', rule: 'k8s.pod.uid' }],
    },
    {
      name: 'k8s.node.uid == nativeId → authoritative',
      attrs: { 'k8s.node.uid': NODE_UID, 'k8s.node.name': 'ip-10-0-1-10.eu-west-1.compute.internal' },
      type: 'k8s.node',
      expected: [{ resourceId: NODE, confidence: 'authoritative', rule: 'k8s.node.uid' }],
    },
    {
      name: 'k8s.namespace.name inside the cluster → authoritative',
      attrs: { 'k8s.namespace.name': 'shop', 'k8s.cluster.uid': CLUSTER_UID },
      type: 'k8s.namespace',
      expected: [{ resourceId: NAMESPACE, confidence: 'authoritative', rule: 'k8s.namespace.name' }],
    },
    {
      name: 'k8s.cluster.uid == cluster nativeId → authoritative',
      attrs: { 'k8s.cluster.uid': CLUSTER_UID, 'k8s.cluster.name': 'renamed-by-operator' },
      type: 'k8s.cluster',
      expected: [{ resourceId: CLUSTER, confidence: 'authoritative', rule: 'k8s.cluster.uid' }],
    },
    {
      name: 'container.id ∈ containerStatuses → authoritative',
      attrs: { 'container.id': CONTAINER_ID, 'container.name': 'web' },
      type: 'container',
      expected: [{ resourceId: CONTAINER, confidence: 'authoritative', rule: 'container.id' }],
    },
    {
      name: 'faas.name + cloud.platform=aws_lambda → authoritative function link on the service entity',
      attrs: { 'service.name': 'checkout-api', 'faas.name': 'checkout-api', 'cloud.platform': 'aws_lambda', 'cloud.region': 'eu-west-1' },
      type: 'service',
      expected: [{ resourceId: lambda.id, confidence: 'authoritative', rule: 'faas.name' }],
    },
    {
      name: 'service.name → app.kubernetes.io/name label (the Deployment and its ReplicaSet) → inferred',
      attrs: { 'service.name': 'web' },
      type: 'service',
      expected: [DEPLOYMENT, REPLICASET].sort().map((resourceId) => ({ resourceId, confidence: 'inferred', rule: 'service.name' })),
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const row = linksFor(c.attrs).find((r) => r.type === c.type);
      expect(row?.links).toEqual(c.expected);
    });
  }

  it('produces no link from unknown attributes or unknown identifiers', () => {
    expect(linksFor({ 'http.route': '/x' })).toEqual([]);
    for (const row of linksFor({ 'host.id': 'i-does-not-exist', 'k8s.pod.uid': 'nope', 'service.name': 'nobody' })) expect(row.links).toEqual([]);
  });

  it('lets a host-supplied explicit link win with confidence declared', () => {
    const explicit: ExplicitLink[] = [{ entityType: 'service', identifying: { 'service.name': 'nobody' }, resourceId: EC2_WEB1 }];
    const [row] = linkEntities(entitiesFromAttrs({ 'service.name': 'nobody' }), index, explicit);
    expect(row?.links).toEqual([{ resourceId: EC2_WEB1, confidence: 'declared', rule: 'explicit' }]);
  });
});

describe('linkEntities: batch semantics', () => {
  const pod: Entity = { type: 'k8s.pod', identifying: { 'k8s.pod.uid': POD_UID } };
  const podAgain: Entity = { type: 'k8s.pod', identifying: { 'k8s.pod.uid': POD_UID }, descriptive: { 'k8s.pod.name': 'other-name' } };
  const svc: Entity = { type: 'service', identifying: { 'service.name': 'web' } };

  it('resolves each distinct entity once, keeps first-seen order and reports a stable key', () => {
    const rows = linkEntities([svc, pod, podAgain, svc], index);
    expect(rows.map((r) => r.entity)).toEqual([svc, pod]);
    expect(rows.map((r) => r.key)).toEqual([entityKey(svc), entityKey(pod)]);
    expect(rows[1]?.links).toEqual([{ resourceId: POD, confidence: 'authoritative', rule: 'k8s.pod.uid' }]);
  });

  it('keys an entity by type and identifying attributes only, with a canonical attribute order', () => {
    expect(entityKey({ type: 'k8s.pod', identifying: { b: '2', a: '1' }, descriptive: { x: 'y' } })).toBe(entityKey({ type: 'k8s.pod', identifying: { a: '1', b: '2' } }));
    expect(entityKey({ type: 'k8s.pod', identifying: { a: '1' } })).not.toBe(entityKey({ type: 'k8s.node', identifying: { a: '1' } }));
  });

  it('returns an empty batch for no entities and never mutates the inputs', () => {
    expect(linkEntities([], index)).toEqual([]);
    const before = structuredClone(podAgain);
    linkEntities([podAgain], index);
    expect(podAgain).toEqual(before);
  });
});
