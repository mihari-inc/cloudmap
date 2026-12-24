// SPDX-License-Identifier: MIT

/**
 * The end-to-end guarantee of the lazy provider split.
 *
 * The Azure and Google Cloud type tables are no longer in the bundle every viewer
 * downloads; they are loaded inside `layout()`, keyed by the providers the estate
 * contains. What must NOT change is the picture: an Azure VM is `cb:virtual-machine`,
 * it is that in the scene `layout()` returns, and it is that in the SVG `renderSvg`
 * writes from the scene alone.
 *
 * These tests go through the real pipeline — no injected registry, no injected icon
 * provider — because an injected one would prove only that the seam exists.
 *
 * The Azure rows are the sharp case and are used as such: they carry an `icon` column,
 * so for a resource whose own kind is still `unknown` the TABLE is the only thing that
 * can produce `cb:virtual-machine`. The Google Cloud rows deliberately carry no icon
 * (their file says so) and supply kind, category and service instead — so they are
 * checked where that shows: a subject with no kind of its own.
 */
import { describe, expect, it } from 'vitest';

import { makeResource } from '../graph/testing.js';
import { loadIconProvider } from '../icons/lazy.js';
import { defaultIconProvider } from '../icons/provider.js';
import { PLAIN_TILE_REF } from '../icons/tier1.js';
import { symbolIdOf } from '../icons/symbol.js';
import { renderSvg } from '../render/svg.js';
import { buildPlan } from './group.js';
import { layout } from './pipeline.js';

const AZURE_VM = 'microsoft.compute/virtualmachines';
const GCP_INSTANCE = 'compute.googleapis.com/Instance';

/** The ref a node carries, found by resource id. */
const iconOf = (nodes: readonly { readonly id: string; readonly icon: string }[], id: string): string | undefined =>
  nodes.find((node) => node.id === id)?.icon;

describe('layout() over lazily-split providers', () => {
  it('draws an Azure VM as cb:virtual-machine, in the scene and in the SVG', async () => {
    const resources = [makeResource({ id: 'vm-1', provider: 'azure', type: AZURE_VM, name: 'vm-1' })];
    const { scene } = await layout({ resources });
    expect(iconOf(scene.nodes, 'vm-1')).toBe('cb:virtual-machine');
    // renderSvg is sync and reads the ref off the scene: it never consults a table.
    expect(renderSvg(scene, { snapshotId: 'lazy-azure' })).toContain(symbolIdOf('cb:virtual-machine'));
  });

  it('resolves a Google Cloud type through the table its scene loaded', async () => {
    const resources = [makeResource({ id: 'gce-1', provider: 'gcp', type: GCP_INSTANCE, kind: 'instance', category: 'compute' })];
    const { scene } = await layout({ resources });
    expect(iconOf(scene.nodes, 'gce-1')).toBe('cb:virtual-machine');

    // Where a GCP row actually decides the glyph: a subject that brought no kind.
    const icons = await loadIconProvider(['gcp']);
    expect(icons.resolve({ provider: 'gcp', type: GCP_INSTANCE }).ref).toBe('cb:virtual-machine');
    expect(icons.resolve({ provider: 'gcp', type: 'storage.googleapis.com/Bucket' }).ref).not.toBe(PLAIN_TILE_REF);
  });

  it('loads every provider an estate mixes, in one run', async () => {
    const resources = [
      makeResource({ id: 'vm-1', provider: 'azure', type: AZURE_VM }),
      makeResource({ id: 'gce-1', provider: 'gcp', type: GCP_INSTANCE, kind: 'instance', category: 'compute' }),
      makeResource({ id: 'ec2-1', provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', category: 'compute' }),
    ];
    const { scene } = await layout({ resources });
    expect(iconOf(scene.nodes, 'vm-1')).toBe('cb:virtual-machine');
    expect(iconOf(scene.nodes, 'gce-1')).toBe('cb:virtual-machine');
    expect(iconOf(scene.nodes, 'ec2-1')).toBe('cb:virtual-machine');
  });

  /**
   * The failure this split could have introduced, stated as a test.
   *
   * `buildPlan` is sync and public; called without a loaded chain it still must not
   * throw and must not hand back a neighbour's icon. It degrades to what an
   * unregistered Azure type has always produced, and the async `layout()` above is
   * what upgrades it.
   */
  it('degrades to the unknown-type glyph, never throws, when the table was never loaded', () => {
    const plan = buildPlan({ resources: [makeResource({ id: 'vm-2', provider: 'azure', type: AZURE_VM })] });
    const ref = iconOf(plan.nodes, 'vm-2');
    expect(ref).toBeDefined();
    expect(ref).not.toBe('cb:virtual-machine');
    expect(ref).toBe(defaultIconProvider.resolve({ provider: 'azure', type: AZURE_VM }).ref);
  });

  it('honours an injected chain instead of loading anything', async () => {
    const resources = [makeResource({ id: 'vm-3', provider: 'azure', type: AZURE_VM })];
    const { scene } = await layout({ resources }, { icons: defaultIconProvider });
    expect(iconOf(scene.nodes, 'vm-3')).not.toBe('cb:virtual-machine');
  });
});
