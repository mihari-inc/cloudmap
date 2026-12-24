// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildResourceIndex, tagKey } from './resource-index.js';
import { loadSnapshotFixture, makeResource } from './testing.js';

describe('buildResourceIndex', () => {
  const k8s = loadSnapshotFixture('k8s-cluster');
  const index = buildResourceIndex(k8s.resources);

  it('indexes every resource by id, in input order', () => {
    expect(index.resources.map((r) => r.id)).toEqual(k8s.resources.map((r) => r.id));
    expect(index.byId.size).toBe(k8s.resources.length);
    expect(index.byId.get('ea62cp2achibxr65m3zfjn5ug7')?.name).toBe('web-7d9f8c6b5-x2k9q');
  });

  it('indexes nativeId, akas and the scheme-less tail of a `scheme://id` aka', () => {
    expect(index.byNativeId.get('6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c')).toEqual(['qohcc5ii7ucn3kjvfho7fhqgzi']);
    expect(index.byAka.get('i-0abc123def456789a')).toEqual(['ibdd6keoqe4nudyenaeapydqg4']);
    const bare = '9f8e7d6c5b4a39281706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b0a';
    expect(index.byAka.get(`containerd://${bare}`)).toEqual(['e3g7yy3otcltpuk2ln26ieods3']);
    expect(index.byAka.get(bare)).toEqual(['e3g7yy3otcltpuk2ln26ieods3']);
  });

  it('indexes tags as `k=v` and names', () => {
    expect(index.byTag.get(tagKey('app.kubernetes.io/name', 'web'))?.length).toBe(5);
    expect(index.byName.get('web')?.length).toBe(4);
  });

  it('indexes the host names of machines: their akas, and the first label of those that are DNS names', () => {
    const dnsName = 'ip-10-0-1-10.eu-west-1.compute.internal';
    const vm = makeResource({ id: 'vm', provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', name: 'web-1', akas: ['i-1', '10.0.1.10', dnsName] });
    const node = makeResource({ id: 'node', provider: 'kubernetes', type: 'v1/Node', kind: 'k8s_node', akas: [dnsName] });
    const eni = makeResource({ id: 'eni', provider: 'aws', type: 'AWS::EC2::NetworkInterface', kind: 'network_interface', akas: [dnsName] });
    const idx = buildResourceIndex([vm, node, eni]);
    expect(idx.byHostName.get(dnsName)).toEqual(['node', 'vm']);
    expect(idx.byHostName.get('ip-10-0-1-10')).toEqual(['node', 'vm']);
    expect(idx.byHostName.get('i-1')).toEqual(['vm']);
    expect(idx.byHostName.get('10.0.1.10')).toEqual(['vm']);
    // An address has no first label, and a display name is not an identifier.
    expect(idx.byHostName.get('10')).toBeUndefined();
    expect(idx.byHostName.get('web-1')).toBeUndefined();
  });

  it('indexes a node and a pod under their own name, which Kubernetes makes their host name, in lower case', () => {
    const node = makeResource({ id: 'node', provider: 'kubernetes', type: 'v1/Node', kind: 'k8s_node', name: 'IP-10-0-1-10.eu-west-1.compute.internal' });
    const pod = makeResource({ id: 'pod', provider: 'kubernetes', type: 'v1/Pod', kind: 'k8s_pod', name: 'web-7d9f8c6b5-x2k9q' });
    const idx = buildResourceIndex([node, pod]);
    expect(idx.byHostName.get('ip-10-0-1-10.eu-west-1.compute.internal')).toEqual(['node']);
    expect(idx.byHostName.get('ip-10-0-1-10')).toEqual(['node']);
    expect(idx.byHostName.get('web-7d9f8c6b5-x2k9q')).toEqual(['pod']);
  });

  it('groups several resources sharing one aka and never mutates its input', () => {
    const a = makeResource({ id: 'a', provider: 'aws', type: 'AWS::EC2::Instance', akas: ['i-1', '10.0.0.1'] });
    const b = makeResource({ id: 'b', provider: 'kubernetes', type: 'v1/Node', akas: ['i-1'] });
    const input = [a, b];
    const snapshot = structuredClone(input);
    const idx = buildResourceIndex(input);
    expect(idx.byAka.get('i-1')).toEqual(['a', 'b']);
    expect(idx.byAka.get('10.0.0.1')).toEqual(['a']);
    expect(input).toEqual(snapshot);
    expect(Object.isFrozen(idx)).toBe(true);
  });
});
