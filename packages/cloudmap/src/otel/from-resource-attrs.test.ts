// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { EntitySchema } from '../model/entity.js';
import { ENTITY_ATTRS, entitiesFromAttrs, entitiesFromLogRecord, entitiesFromSpan, mergeAttrs } from './from-resource-attrs.js';

const typesOf = (attrs: Readonly<Record<string, string>>): string[] => entitiesFromAttrs(attrs).map((e) => e.type);

describe('semantic-conventions pins of the entity builders', () => {
  it('asserts the attribute names so an upstream rename fails the build', () => {
    expect(ENTITY_ATTRS.SERVICE_NAME).toBe('service.name');
    expect(ENTITY_ATTRS.SERVICE_NAMESPACE).toBe('service.namespace');
    expect(ENTITY_ATTRS.SERVICE_INSTANCE_ID).toBe('service.instance.id');
    expect(ENTITY_ATTRS.HOST_ID).toBe('host.id');
    expect(ENTITY_ATTRS.HOST_NAME).toBe('host.name');
    expect(ENTITY_ATTRS.CONTAINER_ID).toBe('container.id');
    expect(ENTITY_ATTRS.K8S_CLUSTER_UID).toBe('k8s.cluster.uid');
    expect(ENTITY_ATTRS.K8S_NAMESPACE_NAME).toBe('k8s.namespace.name');
    expect(ENTITY_ATTRS.K8S_NODE_UID).toBe('k8s.node.uid');
    expect(ENTITY_ATTRS.K8S_POD_UID).toBe('k8s.pod.uid');
    expect(ENTITY_ATTRS.CLOUD_PROVIDER).toBe('cloud.provider');
    expect(ENTITY_ATTRS.CLOUD_ACCOUNT_ID).toBe('cloud.account.id');
    expect(ENTITY_ATTRS.CLOUD_RESOURCE_ID).toBe('cloud.resource_id');
    expect(ENTITY_ATTRS.CLOUD_PLATFORM).toBe('cloud.platform');
    expect(ENTITY_ATTRS.CLOUD_AVAILABILITY_ZONE).toBe('cloud.availability_zone');
    expect(ENTITY_ATTRS.FAAS_NAME).toBe('faas.name');
    expect(ENTITY_ATTRS.PEER_SERVICE).toBe('peer.service');
  });
});

describe('entitiesFromAttrs', () => {
  it('produces no entity from an empty or unknown attribute map', () => {
    expect(entitiesFromAttrs({})).toEqual([]);
    expect(entitiesFromAttrs({ 'http.route': '/x', 'db.system': 'postgresql', hostname: 'ignored' })).toEqual([]);
  });

  it('treats empty strings (a store\'s empty column default) as absent', () => {
    expect(entitiesFromAttrs({ 'service.name': '', 'host.id': '', 'k8s.pod.uid': '' })).toEqual([]);
  });

  it('builds a service entity from service.name with descriptive version and environment only', () => {
    const [service] = entitiesFromAttrs({
      'service.name': 'checkout',
      'service.namespace': 'shop',
      'service.version': '1.4.2',
      'deployment.environment.name': 'prod',
      'k8s.pod.uid': 'pod-1',
    });
    expect(service?.type).toBe('k8s.pod');
    const svc = entitiesFromAttrs({ 'service.name': 'checkout', 'service.namespace': 'shop', 'service.version': '1.4.2', 'deployment.environment.name': 'prod' });
    expect(svc).toEqual([
      {
        type: 'service',
        identifying: { 'service.name': 'checkout', 'service.namespace': 'shop' },
        descriptive: { 'service.version': '1.4.2', 'deployment.environment.name': 'prod' },
      },
    ]);
  });

  it('adds a service.instance entity when service.instance.id is present', () => {
    const entities = entitiesFromAttrs({ 'service.name': 'checkout', 'service.instance.id': 'i-1' });
    expect(entities.map((e) => e.type)).toEqual(['service', 'service.instance']);
    expect(entities[1]?.identifying).toEqual({ 'service.name': 'checkout', 'service.instance.id': 'i-1' });
  });

  it('folds faas.name and its cloud placement into the service entity so a Lambda links to its function', () => {
    const [service] = entitiesFromAttrs({
      'service.name': 'checkout-api',
      'faas.name': 'checkout-api',
      'cloud.platform': 'aws_lambda',
      'cloud.account.id': '123456789012',
      'cloud.region': 'eu-west-1',
      'cloud.provider': 'aws',
    });
    expect(service?.type).toBe('cloud.account');
    const svc = entitiesFromAttrs({ 'service.name': 'checkout-api', 'faas.name': 'checkout-api', 'cloud.platform': 'aws_lambda' }).find((e) => e.type === 'service');
    expect(svc?.descriptive).toEqual({ 'faas.name': 'checkout-api', 'cloud.platform': 'aws_lambda' });
  });

  it('builds a host entity identified by host.id, with cloud placement as descriptive attributes', () => {
    const [host] = entitiesFromAttrs({
      'host.id': 'i-0abc',
      'host.name': 'web-1',
      'cloud.resource_id': 'arn:aws:ec2:eu-west-1:1:instance/i-0abc',
      'cloud.platform': 'aws_ec2',
      'cloud.availability_zone': 'eu-west-1a',
    });
    expect(host).toEqual({
      type: 'host',
      identifying: { 'host.id': 'i-0abc' },
      descriptive: {
        'host.name': 'web-1',
        'cloud.resource_id': 'arn:aws:ec2:eu-west-1:1:instance/i-0abc',
        'cloud.platform': 'aws_ec2',
        'cloud.availability_zone': 'eu-west-1a',
      },
    });
  });

  it('falls back to host.name as the identifying attribute when host.id is absent', () => {
    expect(entitiesFromAttrs({ 'host.name': 'web-1' })).toEqual([{ type: 'host', identifying: { 'host.name': 'web-1' } }]);
  });

  it('builds the Kubernetes entities by uid first, by name only when the uid is absent', () => {
    const attrs = {
      'k8s.cluster.uid': 'cluster-uid',
      'k8s.cluster.name': 'shop-eu',
      'k8s.namespace.name': 'shop',
      'k8s.node.name': 'node-1',
      'k8s.pod.uid': 'pod-uid',
      'k8s.pod.name': 'web-1',
      'k8s.deployment.name': 'web',
      'container.id': 'abc123',
      'container.name': 'web',
    };
    const entities = entitiesFromAttrs(attrs);
    expect(entities.map((e) => e.type)).toEqual(['k8s.cluster', 'k8s.namespace', 'k8s.node', 'k8s.pod', 'container']);
    expect(entities[0]).toEqual({ type: 'k8s.cluster', identifying: { 'k8s.cluster.uid': 'cluster-uid' }, descriptive: { 'k8s.cluster.name': 'shop-eu' } });
    expect(entities[1]).toEqual({ type: 'k8s.namespace', identifying: { 'k8s.namespace.name': 'shop' }, descriptive: { 'k8s.cluster.uid': 'cluster-uid' } });
    expect(entities[2]).toEqual({ type: 'k8s.node', identifying: { 'k8s.node.name': 'node-1' }, descriptive: { 'k8s.cluster.uid': 'cluster-uid' } });
    expect(entities[3]).toEqual({
      type: 'k8s.pod',
      identifying: { 'k8s.pod.uid': 'pod-uid' },
      descriptive: { 'k8s.pod.name': 'web-1', 'k8s.namespace.name': 'shop', 'k8s.cluster.uid': 'cluster-uid', 'k8s.deployment.name': 'web' },
    });
    expect(entities[4]).toEqual({ type: 'container', identifying: { 'container.id': 'abc123' }, descriptive: { 'container.name': 'web', 'k8s.pod.uid': 'pod-uid' } });
  });

  it('identifies a pod by namespace + name when it carries no uid', () => {
    const [pod] = entitiesFromAttrs({ 'k8s.pod.name': 'web-1', 'k8s.namespace.name': 'shop' }).filter((e) => e.type === 'k8s.pod');
    expect(pod?.identifying).toEqual({ 'k8s.pod.name': 'web-1', 'k8s.namespace.name': 'shop' });
  });

  it('builds a cloud.account entity from cloud.account.id', () => {
    expect(entitiesFromAttrs({ 'cloud.account.id': '123456789012', 'cloud.provider': 'aws', 'cloud.region': 'eu-west-1' })).toEqual([
      { type: 'cloud.account', identifying: { 'cloud.account.id': '123456789012', 'cloud.provider': 'aws' }, descriptive: { 'cloud.region': 'eu-west-1' } },
    ]);
  });

  it('emits entities in a fixed order and every one validates against EntitySchema', () => {
    const entities = entitiesFromAttrs({
      'service.name': 's',
      'service.instance.id': 'i',
      'host.id': 'h',
      'container.id': 'c',
      'k8s.cluster.uid': 'k',
      'k8s.namespace.name': 'n',
      'k8s.node.uid': 'nd',
      'k8s.pod.uid': 'p',
      'cloud.account.id': 'a',
    });
    expect(typesOf({ 'service.name': 's', 'service.instance.id': 'i', 'host.id': 'h', 'container.id': 'c', 'k8s.cluster.uid': 'k', 'k8s.namespace.name': 'n', 'k8s.node.uid': 'nd', 'k8s.pod.uid': 'p', 'cloud.account.id': 'a' })).toEqual([
      'cloud.account',
      'k8s.cluster',
      'k8s.namespace',
      'k8s.node',
      'host',
      'k8s.pod',
      'container',
      'service',
      'service.instance',
    ]);
    for (const entity of entities) expect(EntitySchema.safeParse(entity).success).toBe(true);
  });

  it('never mutates its input', () => {
    const attrs = { 'service.name': 'checkout', 'host.id': 'i-1' };
    const before = structuredClone(attrs);
    entitiesFromAttrs(attrs);
    expect(attrs).toEqual(before);
  });
});

describe('mergeAttrs', () => {
  it('lets later maps win, drops empty values and ignores undefined maps', () => {
    expect(mergeAttrs({ a: '1', b: '2', c: '' }, undefined, { b: '3', d: '' })).toEqual({ a: '1', b: '3' });
  });
});

describe('row adapters (what the app hands over)', () => {
  it('reads a log record: resource wins over attributes, out-of-band names fill service.name and host.name', () => {
    const entities = entitiesFromLogRecord({
      service: 'checkout',
      host: 'web-1',
      attributes: { 'k8s.pod.uid': 'from-attrs', 'http.route': '/x' },
      resource: { 'k8s.pod.uid': 'from-resource', 'k8s.namespace.name': 'shop' },
    });
    expect(entities.map((e) => e.type)).toEqual(['k8s.namespace', 'host', 'k8s.pod', 'service']);
    expect(entities.find((e) => e.type === 'k8s.pod')?.identifying).toEqual({ 'k8s.pod.uid': 'from-resource' });
    expect(entities.find((e) => e.type === 'host')?.identifying).toEqual({ 'host.name': 'web-1' });
    expect(entities.find((e) => e.type === 'service')?.identifying).toEqual({ 'service.name': 'checkout' });
  });

  it('does not let the log columns override explicit resource attributes', () => {
    const entities = entitiesFromLogRecord({ service: 'column', host: 'column-host', resource: { 'service.name': 'resource', 'host.id': 'i-1', 'host.name': 'resource-host' } });
    expect(entities.find((e) => e.type === 'service')?.identifying).toEqual({ 'service.name': 'resource' });
    expect(entities.find((e) => e.type === 'host')).toEqual({ type: 'host', identifying: { 'host.id': 'i-1' }, descriptive: { 'host.name': 'resource-host' } });
  });

  it('reads a span (attributes only, out-of-band service name as the fallback)', () => {
    expect(entitiesFromSpan({ service: 'checkout', attributes: { 'peer.service': 'orders', 'host.id': 'i-1' } })).toEqual([
      { type: 'host', identifying: { 'host.id': 'i-1' } },
      { type: 'service', identifying: { 'service.name': 'checkout' } },
    ]);
    expect(entitiesFromSpan({ service: '' })).toEqual([]);
    expect(entitiesFromSpan({})).toEqual([]);
  });
});
