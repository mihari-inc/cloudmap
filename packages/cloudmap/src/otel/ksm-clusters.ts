// SPDX-License-Identifier: MIT

/**
 * Which clusters a bag of kube-state-metrics samples describes.
 *
 * Several clusters can ship their series to one store, and nothing but the
 * `cluster` label tells them apart: two of them both have a `kube-system`
 * namespace and can both have a node of the same name. The samples are split
 * before a tree is built, one tree per cluster.
 */
import { addAkas } from '../model/ids.js';
import { UNNAMED_CLUSTER, ksmClusterUid } from './ksm-resources.js';
import { parseNodeProviderId } from './provider-id.js';
import type { KsmSample } from './types.js';
import { nonEmpty } from './types.js';

export { UNNAMED_CLUSTER };

/** A node as its machine is known elsewhere: the `akas` a discovery agent gives it too. */
export interface KsmClusterNode {
  readonly name: string;
  /** Its provider id, the instance id in it, its system UUID. */
  readonly akas: readonly string[];
}

/** The samples of one cluster, and what tells it from the others. */
export interface KsmClusterSamples {
  /** The synthetic uid `buildKsmTree` gives the tree of these samples. */
  readonly uid: string;
  /** The `cluster` label of the series, or {@link UNNAMED_CLUSTER} when they carry none. */
  readonly name: string;
  readonly nodes: readonly KsmClusterNode[];
  readonly samples: readonly KsmSample[];
}

const nodesOf = (samples: readonly KsmSample[]): readonly KsmClusterNode[] =>
  samples.flatMap(({ metricName, labels }) => {
    const name = nonEmpty(labels['node']);
    if (metricName !== 'kube_node_info' || name === undefined) return [];
    const systemUuid = nonEmpty(labels['system_uuid']);
    const akas = addAkas(parseNodeProviderId(labels['provider_id'] ?? '')?.akas ?? [], ...(systemUuid === undefined ? [] : [systemUuid]));
    return [Object.freeze({ name, akas: Object.freeze(akas) })];
  });

/** Splits samples by cluster, sorted by name; the samples are never modified. */
export const splitKsmClusters = (samples: readonly KsmSample[]): readonly KsmClusterSamples[] => {
  const byName = new Map<string, KsmSample[]>();
  for (const sample of samples) {
    const name = nonEmpty(sample.labels['cluster']) ?? UNNAMED_CLUSTER;
    const own = byName.get(name);
    if (own === undefined) byName.set(name, [sample]);
    else own.push(sample);
  }
  return Object.freeze(
    [...byName.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, own]) => Object.freeze({ uid: ksmClusterUid(name), name, nodes: Object.freeze(nodesOf(own)), samples: Object.freeze(own) })),
  );
};
