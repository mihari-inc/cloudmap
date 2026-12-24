// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { PACK_OPTIONS, PARTITION_ACTIVATE, PARTITION_INDEX } from './elk-options.js';
import { PACK_MIN_CHILDREN, buildElkGraph } from './elk-graph.js';
import { buildPlan } from './group.js';
import type { ElkNode } from './types.js';
import { buildEstate, edge } from './testing.js';

const estate = buildEstate([
  { id: 'acct', kind: 'account' },
  { id: 'vpc', kind: 'network', parent: 'acct' },
  { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
  { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
  { id: 'web', kind: 'instance', parent: 'sub-a' },
  { id: 'api', kind: 'instance', parent: 'sub-b' },
]);

const find = (node: ElkNode, id: string): ElkNode | undefined =>
  node.id === id ? node : (node.children ?? []).map((c) => find(c, id)).find((n) => n !== undefined);

const plan = buildPlan({ resources: estate, relationships: [edge('web', 'api')] });

describe('buildElkGraph', () => {
  it('nests children under their parent and sizes the leaves', () => {
    const { graph } = buildElkGraph(plan);
    expect(find(graph, 'vpc')?.children?.map((c) => c.id)).toEqual(['sub-a', 'sub-b']);
    const leaf = find(graph, 'web');
    expect(leaf?.width).toBeGreaterThan(0);
    expect(leaf?.height).toBeGreaterThan(0);
    expect(leaf?.children).toBeUndefined();
  });

  it('activates partitioning on the container whose children carry a zone, and on no other', () => {
    const { graph, partitionedContainers } = buildElkGraph(plan);
    expect(partitionedContainers).toEqual(['vpc']);
    expect(find(graph, 'vpc')?.layoutOptions?.[PARTITION_ACTIVATE]).toBe('true');
    expect(find(graph, 'acct')?.layoutOptions?.[PARTITION_ACTIVATE]).toBeUndefined();
    expect(graph.layoutOptions?.[PARTITION_ACTIVATE]).toBeUndefined();
  });

  it('numbers the partitions by zone name, index 0 leftmost', () => {
    const { graph, zoneIndex } = buildElkGraph(plan);
    expect([...zoneIndex.entries()]).toEqual([
      ['eu-west-1a', 0],
      ['eu-west-1b', 1],
    ]);
    expect(find(graph, 'sub-a')?.layoutOptions?.[PARTITION_INDEX]).toBe('0');
    expect(find(graph, 'sub-b')?.layoutOptions?.[PARTITION_INDEX]).toBe('1');
    expect(find(graph, 'web')?.layoutOptions?.[PARTITION_INDEX]).toBeUndefined();
  });

  it('leaves a single-zone container unpartitioned so its band is not drawn twice', () => {
    // Importers give a leaf the zone of the subnet holding it, so a subnet ends up
    // with zoned children while spanning one zone itself. Banding it would repeat
    // the zone the enclosing VPC band already shows, on top of the subnet's label.
    const zoned = buildEstate([
      { id: 'acct', kind: 'account' },
      { id: 'vpc', kind: 'network', parent: 'acct' },
      { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
      { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
      { id: 'web', kind: 'instance', parent: 'sub-a', zone: 'eu-west-1a' },
      { id: 'api', kind: 'instance', parent: 'sub-b', zone: 'eu-west-1b' },
    ]);
    const { partitionedContainers } = buildElkGraph(buildPlan({ resources: zoned, relationships: [] }));
    expect(partitionedContainers).toEqual(['vpc']);
  });

  it('omits partitions entirely when asked', () => {
    const { graph, partitionedContainers } = buildElkGraph(plan, { partition: false });
    expect(partitionedContainers).toEqual([]);
    expect(find(graph, 'vpc')?.layoutOptions?.[PARTITION_ACTIVATE]).toBeUndefined();
  });

  it('declares an edge on the lowest common ancestor of its endpoints', () => {
    const { graph } = buildElkGraph(plan);
    expect(find(graph, 'vpc')?.edges?.map((e) => `${e.sources[0]}->${e.targets[0]}`)).toEqual(['web->api']);
    expect(graph.edges ?? []).toHaveLength(0);
  });

  it('declares a root-level edge on the root when the endpoints have no common ancestor', () => {
    const twoTrees = buildEstate([
      { id: 'a', kind: 'network' },
      { id: 'b', kind: 'network' },
    ]);
    const { graph } = buildElkGraph(buildPlan({ resources: twoTrees, relationships: [edge('a', 'b')] }));
    expect(graph.edges).toHaveLength(1);
  });

  it('seeds previous positions and switches ELK to interactive only then', () => {
    const plain = buildElkGraph(plan);
    expect(plain.graph.layoutOptions?.['elk.interactive']).toBeUndefined();
    const seeded = buildElkGraph(plan, { previousPositions: { web: { x: 7, y: 9, width: 120, height: 64 } } });
    expect(seeded.graph.layoutOptions?.['elk.interactive']).toBe('true');
    expect(seeded.graph.layoutOptions?.['elk.layered.crossingMinimization.semiInteractive']).toBe('true');
    const leaf = find(seeded.graph, 'web');
    expect(leaf?.x).toBe(7);
    expect(leaf?.y).toBe(9);
    expect(leaf?.layoutOptions?.['elk.position']).toBe('(7,9)');
  });

  /**
   * ELK layered puts unconnected nodes in one layer, so a subnet holding 60 plain
   * tiles came out 152 x 5300 - one tile wide, 60 tall. `rectpacking` is the ELK
   * algorithm for a bag of boxes, and elkjs honours it on a nested node.
   */
  describe('a container of tiles no edge touches', () => {
    const bagOf = (count: number, relationships: readonly ReturnType<typeof edge>[] = []) =>
      buildElkGraph(
        buildPlan({
          resources: buildEstate([
            { id: 'sub', kind: 'subnet' },
            ...Array.from({ length: count }, (_, i) => ({ id: `i${i}`, kind: 'instance', parent: 'sub' })),
          ]),
          relationships: [...relationships],
        }),
      );

    it('is packed into a grid instead of a column', () => {
      const options = find(bagOf(PACK_MIN_CHILDREN).graph, 'sub')?.layoutOptions ?? {};
      expect(options['elk.algorithm']).toBe(PACK_OPTIONS['elk.algorithm']);
      expect(options['elk.aspectRatio']).toBe(PACK_OPTIONS['elk.aspectRatio']);
    });

    it('keeps layered when it is small enough to read as a column', () => {
      expect(find(bagOf(PACK_MIN_CHILDREN - 1).graph, 'sub')?.layoutOptions?.['elk.algorithm']).toBeUndefined();
    });

    /** ELK refuses an edge whose two ends are laid out by different algorithms. */
    it('keeps layered as soon as one edge touches a child', () => {
      expect(find(bagOf(PACK_MIN_CHILDREN, [edge('i0', 'i1')]).graph, 'sub')?.layoutOptions?.['elk.algorithm']).toBeUndefined();
    });

    it('keeps layered on a partitioned container, whose zones layered orders', () => {
      expect(find(buildElkGraph(plan).graph, 'vpc')?.layoutOptions?.['elk.algorithm']).toBeUndefined();
    });
  });

  it('carries the seed and is deterministic', () => {
    expect(buildElkGraph(plan, { seed: 3 }).graph.layoutOptions?.['elk.randomSeed']).toBe('3');
    expect(buildElkGraph(plan)).toEqual(buildElkGraph(plan));
  });
});
