// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildKsmTree } from './from-ksm.js';
import { UNNAMED_CLUSTER, splitKsmClusters } from './ksm-clusters.js';
import type { KsmSample } from './types.js';

const sample = (metricName: string, labels: Record<string, string>): KsmSample => ({ metricName, labels, value: 1 });
const pod = (name: string, labels: Record<string, string> = {}): KsmSample => sample('kube_pod_info', { namespace: 'shop', pod: name, ...labels });

describe('splitKsmClusters', () => {
  it('gives each cluster its own samples, named by their `cluster` label, in a stable order', () => {
    const eu = [pod('web-1', { cluster: 'prod-eu' }), sample('kube_node_info', { cluster: 'prod-eu', node: 'n1' })];
    const us = [pod('web-1', { cluster: 'prod-us' })];
    const unnamed = [pod('web-1'), pod('web-2', { cluster: '' })];
    const [first, second] = [[...us, ...unnamed, ...eu], [...eu, ...us, ...unnamed]].map((samples) =>
      splitKsmClusters(samples).map((c) => [c.name, c.samples]),
    );
    expect(first).toEqual([
      [UNNAMED_CLUSTER, unnamed],
      ['prod-eu', eu],
      ['prod-us', us],
    ]);
    expect(second).toEqual(first);
  });

  it('gives a cluster the uid of the tree its samples build, so a host can look it up before building it', async () => {
    const clusters = splitKsmClusters([pod('web-1', { cluster: 'prod-eu' }), pod('web-1')]);
    expect(clusters).toHaveLength(2);
    for (const { uid, name, samples } of clusters) {
      const { cluster } = await buildKsmTree(samples, { observedAt: '2026-12-23T02:20:00.000Z' });
      expect({ uid: cluster.uid, name: cluster.name }).toEqual({ uid, name });
    }
  });

  it('lists the nodes under the ids their machines have elsewhere, those of the tree', async () => {
    const samples = [
      sample('kube_node_info', { node: 'n1', provider_id: 'aws:///eu-west-1a/i-0abc', system_uuid: 'ec2-uuid', internal_ip: '10.0.0.1' }),
      sample('kube_node_info', { node: 'n2', internal_ip: '10.0.0.2' }),
      sample('kube_node_status_condition', { node: 'n3', condition: 'Ready' }),
      pod('web-1', { node: 'n1' }),
    ];
    const nodes = splitKsmClusters(samples)[0]?.nodes;
    expect(nodes).toEqual([
      { name: 'n1', akas: ['aws:///eu-west-1a/i-0abc', 'i-0abc', 'ec2-uuid'] },
      { name: 'n2', akas: [] },
    ]);
    const { resources } = await buildKsmTree(samples, { observedAt: '2026-12-23T02:20:00.000Z' });
    expect(resources.find((resource) => resource.name === 'n1')?.akas).toEqual(expect.arrayContaining([...(nodes?.[0]?.akas ?? [])]));
  });

  it('has nothing to split without samples', () => {
    expect(splitKsmClusters([])).toEqual([]);
  });
});
