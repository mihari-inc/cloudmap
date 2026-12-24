// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { clusterObjects, storageClass, webIngress, webPod, widget } from './__fixtures__/cluster.js';
import { PLANTED, PLANTED_MARKERS } from './__fixtures__/planted.js';
import { at, stringAt } from './json.js';
import { pruneObject } from './prune.js';

const json = (value: unknown): string => JSON.stringify(value);

describe('pruneObject', () => {
  it('drops managedFields from every object', () => {
    for (const object of clusterObjects) {
      expect(at(pruneObject(object), 'metadata.managedFields')).toBeUndefined();
      expect(json(pruneObject(object))).not.toContain('managedFields');
    }
  });

  it('never surfaces a planted secret, an env value or a last-applied annotation', () => {
    const pruned = json(clusterObjects.map(pruneObject));
    for (const marker of PLANTED_MARKERS) expect(pruned).not.toContain(marker);
    expect(pruned).not.toContain('last-applied-configuration');
    expect(pruned).not.toContain('envFrom');
    expect(pruned).not.toContain('imagePullSecrets');
  });

  it('keeps annotations only under the prefix allowlist', () => {
    const annotations = at(pruneObject(webPod), 'metadata.annotations');
    expect(annotations).toEqual({ 'service.beta.kubernetes.io/aws-load-balancer-type': 'nlb' });
  });

  it('keeps the identity, the image and the ports of a pod but not its command line', () => {
    const pruned = pruneObject(webPod);
    expect(stringAt(pruned, 'metadata.uid')).toBe(webPod.metadata?.uid);
    expect(stringAt(pruned, 'spec.nodeName')).toBe('ip-10-0-1-10.eu-west-1.compute.internal');
    expect(stringAt(pruned, 'spec.containers.0.image')).toBe('registry.example.com/shop/web:1.42.0');
    expect(at(pruned, 'spec.containers.0.args')).toBeUndefined();
    expect(at(pruned, 'spec.containers.0.command')).toBeUndefined();
    expect(at(pruned, 'spec.containers.0.env')).toBeUndefined();
    expect(at(pruned, 'spec.securityContext')).toBeUndefined();
  });

  it('keeps the persistent-volume-claim reference of a pod volume and nothing else of it', () => {
    const volumes = at(pruneObject(webPod), 'spec.volumes');
    expect(volumes).toEqual([{ name: 'data', persistentVolumeClaim: { claimName: 'data-web' } }, { name: 'creds' }, { name: 'config' }]);
    expect(json(volumes)).not.toContain('secret');
    expect(json(volumes)).not.toContain('configMap');
  });

  it('never keeps a TLS secret name or a StorageClass parameter value', () => {
    expect(json(pruneObject(webIngress))).not.toContain(PLANTED.tlsSecret);
    const parameters = at(pruneObject(storageClass), 'parameters');
    expect(Object.keys(parameters as Record<string, unknown>)).toEqual(['type', 'encrypted', 'kmsKeyId']);
    expect(json(parameters)).not.toContain(PLANTED.storageClassParameter);
  });

  it('degrades an unknown kind to its identity instead of throwing', () => {
    const pruned = pruneObject(widget);
    expect(pruned.apiVersion).toBe('example.com/v1');
    expect(pruned.kind).toBe('Widget');
    expect(stringAt(pruned, 'metadata.name')).toBe('sprocket');
    expect(at(pruned, 'spec')).toBeUndefined();
  });

  it('never mutates its input', () => {
    const before = json(webPod);
    pruneObject(webPod);
    expect(json(webPod)).toBe(before);
  });

  it('is idempotent, because an object is pruned twice on the live path', () => {
    // The adapter prunes inside the informer callback and the store prunes
    // again inside `apply`, so everything the collector holds has been through
    // this function twice. Were it not idempotent, a live snapshot would carry
    // different fields from the single-pruned objects every other test asserts.
    for (const object of clusterObjects) expect(pruneObject(pruneObject(object))).toEqual(pruneObject(object));
  });
});
