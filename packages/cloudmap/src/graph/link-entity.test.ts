// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { Entity, ExplicitLink } from '../model/entity.js';
import { LINK_RULE_IDS, SEMCONV_ATTRS, linkEntity } from './link-entity.js';
import { buildResourceIndex } from './resource-index.js';
import { loadSnapshotFixture, makeResource } from './testing.js';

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
const gcpFn = makeResource({ ...lambda, id: 'gcpfnaaaaaaaaaaaaaaaaaaaaa', provider: 'gcp', type: 'cloudfunctions.googleapis.com/CloudFunction', nativeId: 'gcp-fn', scope: { provider: 'gcp', account: 'p' } });
const ecsService = makeResource({ id: 'ecssvcaaaaaaaaaaaaaaaaaaaa', provider: 'aws', type: 'AWS::ECS::Service', kind: 'k8s_workload', name: 'web', scope: { provider: 'aws', account: '123456789012' } });
const taggedDb = makeResource({ id: 'taggeddbaaaaaaaaaaaaaaaaaa', provider: 'aws', type: 'AWS::RDS::DBInstance', kind: 'database', name: 'orders-db', tags: { service: 'web' }, scope: { provider: 'aws', account: '123456789012' } });
const index = buildResourceIndex([...k8s.resources, ...aws.resources, lambda, gcpFn, ecsService, taggedDb]);
/** The private DNS name two accounts give an instance each when they reuse a CIDR. */
const SHARED_DNS_NAME = 'ip-10-9-9-9.eu-west-1.compute.internal';
const twin = (id: string, account: string) =>
  makeResource({ id, provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', akas: [SHARED_DNS_NAME], scope: { provider: 'aws', account } });
const twinsIndex = buildResourceIndex([twin('stagingtwinaaaaaaaaaaaaaaa', 'staging'), twin('productiontwinaaaaaaaaaaaa', 'production')]);

const entity = (type: Entity['type'], identifying: Record<string, string>, descriptive?: Record<string, string>): Entity => ({
  type,
  identifying,
  ...(descriptive === undefined ? {} : { descriptive }),
});

const CLUSTER = 'qohcc5ii7ucn3kjvfho7fhqgzi';
const NAMESPACE = '5wde6ws5bnqphxdklgjqlu6zdk';
const NODE = 'ibdd6keoqe4nudyenaeapydqg4';
const DEPLOYMENT = '5ux6aczj2gf3d5ijf4dropvlm6';
const REPLICASET = '6xcpfphwhoilobxuvepd2sbrp5';
const POD = 'ea62cp2achibxr65m3zfjn5ug7';
const CONTAINER = 'e3g7yy3otcltpuk2ln26ieods3';
const EC2_WEB1 = '6ypuex6yd2m3vbyu73g3nnxfh5';
const EC2_WEB2 = 't76kzzbzrmwap2m6bf4bcykd5z';
const EC2_WEB1_DNS_NAME = 'ec2-52-18-1-10.eu-west-1.compute.amazonaws.com';
const CONTAINER_ID = '9f8e7d6c5b4a39281706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b0a';

describe('semantic-conventions pins', () => {
  it('asserts the incubating attribute names so an upstream rename fails the build', () => {
    expect(SEMCONV_ATTRS.CLOUD_RESOURCE_ID).toBe('cloud.resource_id');
    expect(SEMCONV_ATTRS.CLOUD_PLATFORM).toBe('cloud.platform');
    expect(SEMCONV_ATTRS.HOST_ID).toBe('host.id');
    expect(SEMCONV_ATTRS.HOST_NAME).toBe('host.name');
    expect(SEMCONV_ATTRS.FAAS_NAME).toBe('faas.name');
    expect(SEMCONV_ATTRS.K8S_POD_UID).toBe('k8s.pod.uid');
    expect(SEMCONV_ATTRS.CONTAINER_ID).toBe('container.id');
    expect(SEMCONV_ATTRS.SERVICE_NAME).toBe('service.name');
  });

  it('runs rules in confidence order: explicit, authoritative rules, then the inferred service.name rule', () => {
    expect(LINK_RULE_IDS[0]).toBe('explicit');
    expect(LINK_RULE_IDS.at(-1)).toBe('service.name');
    expect(LINK_RULE_IDS.indexOf('cloud.resource_id')).toBeLessThan(LINK_RULE_IDS.indexOf('host.id'));
    expect(LINK_RULE_IDS.indexOf('host.id')).toBeLessThan(LINK_RULE_IDS.indexOf('host.name'));
    expect(LINK_RULE_IDS.indexOf('k8s.node.uid')).toBeLessThan(LINK_RULE_IDS.indexOf('k8s.node.name'));
    expect(LINK_RULE_IDS.indexOf('k8s.pod.uid')).toBeLessThan(LINK_RULE_IDS.indexOf('k8s.cluster.uid'));
    expect(new Set(LINK_RULE_IDS).size).toBe(LINK_RULE_IDS.length);
  });
});

describe('linkEntity rules table', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly entity: Entity; readonly expected: ReturnType<typeof linkEntity> }> = [
    {
      name: 'cloud.resource_id == nativeId (authoritative)',
      entity: entity('host', { 'cloud.resource_id': 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123def456789a' }),
      expected: [{ resourceId: EC2_WEB1, confidence: 'authoritative', rule: 'cloud.resource_id' }],
    },
    {
      name: 'host.id in akas links both the EC2 instance and the Kubernetes node that represents it',
      entity: entity('host', { 'host.id': 'i-0abc123def456789a' }),
      expected: [
        { resourceId: EC2_WEB1, confidence: 'authoritative', rule: 'host.id' },
        { resourceId: NODE, confidence: 'authoritative', rule: 'host.id' },
      ],
    },
    {
      name: 'k8s.pod.uid == nativeId',
      entity: entity('k8s.pod', { 'k8s.pod.uid': '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', 'k8s.cluster.uid': '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c' }),
      expected: [{ resourceId: POD, confidence: 'authoritative', rule: 'k8s.pod.uid' }],
    },
    {
      name: 'k8s.node.uid == nativeId',
      entity: entity('k8s.node', { 'k8s.node.uid': 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e' }),
      expected: [{ resourceId: NODE, confidence: 'authoritative', rule: 'k8s.node.uid' }],
    },
    {
      name: 'k8s.<workload>.uid == nativeId',
      entity: entity('service', { 'k8s.deployment.uid': '1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7a8b' }),
      expected: [{ resourceId: DEPLOYMENT, confidence: 'authoritative', rule: 'k8s.workload.uid' }],
    },
    {
      name: 'k8s.namespace.name inside the cluster',
      entity: entity('k8s.namespace', { 'k8s.namespace.name': 'shop', 'k8s.cluster.uid': '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c' }),
      expected: [{ resourceId: NAMESPACE, confidence: 'authoritative', rule: 'k8s.namespace.name' }],
    },
    {
      name: 'k8s.cluster.uid == cluster nativeId (the cluster is the scope account)',
      entity: entity('k8s.cluster', { 'k8s.cluster.uid': '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c' }),
      expected: [{ resourceId: CLUSTER, confidence: 'authoritative', rule: 'k8s.cluster.uid' }],
    },
    {
      name: 'container.id matches the runtime-prefixed aka and beats the pod uid the container entity also carries',
      entity: entity('container', { 'container.id': CONTAINER_ID }, { 'k8s.pod.uid': '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f' }),
      expected: [{ resourceId: CONTAINER, confidence: 'authoritative', rule: 'container.id' }],
    },
    {
      name: 'faas.name + cloud.platform=aws_lambda → the Lambda by name',
      entity: entity('service.instance', { 'faas.name': 'checkout-api', 'cloud.platform': 'aws_lambda' }),
      expected: [{ resourceId: lambda.id, confidence: 'authoritative', rule: 'faas.name' }],
    },
    {
      name: 'faas.name without a platform is only inferred and matches every provider',
      entity: entity('service.instance', { 'faas.name': 'checkout-api' }),
      expected: [
        { resourceId: gcpFn.id, confidence: 'inferred', rule: 'faas.name' },
        { resourceId: lambda.id, confidence: 'inferred', rule: 'faas.name' },
      ],
    },
    {
      name: 'host.name is a DNS name the machine is known by (inferred: a host names itself)',
      entity: entity('host', { 'host.name': EC2_WEB1_DNS_NAME }),
      expected: [{ resourceId: EC2_WEB1, confidence: 'inferred', rule: 'host.name' }],
    },
    {
      name: 'a short host.name is the first label of that DNS name',
      entity: entity('host', { 'host.name': 'ec2-52-18-1-10' }),
      expected: [{ resourceId: EC2_WEB1, confidence: 'inferred', rule: 'host.name' }],
    },
    {
      name: 'host.name is an address shared by the EC2 instance and the Kubernetes node that represents it',
      entity: entity('host', { 'host.name': '10.0.1.10' }),
      expected: [EC2_WEB1, NODE].sort().map((resourceId) => ({ resourceId, confidence: 'inferred' as const, rule: 'host.name' })),
    },
    {
      name: 'host.name is read whatever its case',
      entity: entity('host', { 'host.name': EC2_WEB1_DNS_NAME.toUpperCase() }),
      expected: [{ resourceId: EC2_WEB1, confidence: 'inferred', rule: 'host.name' }],
    },
    {
      name: 'host.name is the name of a pod: Kubernetes names the host of its containers after it',
      entity: entity('host', { 'host.name': 'web-7d9f8c6b5-x2k9q' }),
      expected: [{ resourceId: POD, confidence: 'inferred', rule: 'host.name' }],
    },
    {
      name: 'k8s.node.name inside the cluster',
      entity: entity('k8s.node', { 'k8s.node.name': 'ip-10-0-1-10.eu-west-1.compute.internal', 'k8s.cluster.uid': '6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c' }),
      expected: [{ resourceId: NODE, confidence: 'authoritative', rule: 'k8s.node.name' }],
    },
    {
      name: 'k8s.node.name is the name of the node, not one of its addresses',
      entity: entity('k8s.node', { 'k8s.node.name': '10.0.1.10' }),
      expected: [],
    },
    {
      name: 'k8s.node.name of another cluster links nothing',
      entity: entity('k8s.node', { 'k8s.node.name': 'ip-10-0-1-10.eu-west-1.compute.internal', 'k8s.cluster.uid': 'another-cluster' }),
      expected: [],
    },
    {
      name: 'host.name never matches the display name of a machine',
      entity: entity('host', { 'host.name': 'web-1' }),
      expected: [],
    },
    {
      name: 'host.id beats the host.name the same host carries',
      entity: entity('host', { 'host.id': 'i-0fed987cba654321b' }, { 'host.name': '10.0.1.10' }),
      expected: [{ resourceId: EC2_WEB2, confidence: 'authoritative', rule: 'host.id' }],
    },
    {
      name: 'service.name → app.kubernetes.io/name workloads, ECS service and tag service|app (inferred)',
      entity: entity('service', { 'service.name': 'web' }),
      expected: [DEPLOYMENT, REPLICASET, ecsService.id, taggedDb.id].sort().map((resourceId) => ({ resourceId, confidence: 'inferred' as const, rule: 'service.name' })),
    },
    {
      name: 'service.name narrowed to one cluster keeps the non-Kubernetes matches',
      entity: entity('service', { 'service.name': 'web', 'k8s.cluster.uid': 'another-cluster' }),
      expected: [ecsService.id, taggedDb.id].sort().map((resourceId) => ({ resourceId, confidence: 'inferred' as const, rule: 'service.name' })),
    },
    {
      name: 'no rule matches → empty',
      entity: entity('service', { 'service.name': 'nothing-here', 'host.id': 'i-missing' }),
      expected: [],
    },
  ];

  it.each(cases)('$name', ({ entity: e, expected }) => {
    expect(linkEntity(e, index)).toEqual(expected);
  });

  it('host.name shared by two machines of one kind names neither: a host is one machine', () => {
    expect(linkEntity(entity('host', { 'host.name': SHARED_DNS_NAME }), twinsIndex)).toEqual([]);
    expect(linkEntity(entity('host', { 'host.name': 'ip-10-9-9-9' }), twinsIndex)).toEqual([]);
  });

  it('descriptive attributes are consulted after identifying ones', () => {
    const e = entity('service', { 'service.name': 'web' }, { 'k8s.pod.uid': '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f' });
    expect(linkEntity(e, index)).toEqual([{ resourceId: POD, confidence: 'authoritative', rule: 'k8s.pod.uid' }]);
  });
});

describe('linkEntity explicit links', () => {
  const explicit: readonly ExplicitLink[] = [
    { entityType: 'service', identifying: { 'service.name': 'web', 'deployment.environment.name': 'prod' }, resourceId: DEPLOYMENT },
    { entityType: 'host', identifying: { 'host.id': 'i-0abc123def456789a' }, resourceId: EC2_WEB1 },
  ];

  it('win over every rule with confidence declared', () => {
    expect(linkEntity(entity('host', { 'host.id': 'i-0abc123def456789a' }), index, explicit)).toEqual([
      { resourceId: EC2_WEB1, confidence: 'declared', rule: 'explicit' },
    ]);
  });

  it('match only when the entity type and every identifying attribute of the link agree', () => {
    const partial = entity('service', { 'service.name': 'web' });
    expect(linkEntity(partial, index, explicit).every((l) => l.rule === 'service.name')).toBe(true);
    const full = entity('service', { 'service.name': 'web', 'deployment.environment.name': 'prod', 'extra': 'ignored' });
    expect(linkEntity(full, index, explicit)).toEqual([{ resourceId: DEPLOYMENT, confidence: 'declared', rule: 'explicit' }]);
    const otherType = linkEntity(entity('service.instance', full.identifying), index, explicit);
    expect(otherType.length).toBeGreaterThan(0);
    expect(otherType.every((l) => l.rule === 'service.name' && l.confidence === 'inferred')).toBe(true);
  });

  it('never mutates the entity, the index or the explicit links', () => {
    const e = entity('host', { 'host.id': 'i-0abc123def456789a' });
    const snapshot = structuredClone({ e, explicit });
    linkEntity(e, index, explicit);
    expect({ e, explicit }).toEqual(snapshot);
  });
});
