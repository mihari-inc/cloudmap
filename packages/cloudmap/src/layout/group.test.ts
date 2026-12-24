// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { makeRelationship, makeResource } from '../graph/testing.js';
import type { View } from '../model/view.js';
import { buildPlan, groupNodeId } from './group.js';
import { buildEstate, edge, loadLayoutFixture } from './testing.js';

const view = (partial: Partial<View>): View => ({
  name: 'v',
  filter: '',
  groupBy: [],
  projection: '2d',
  excludedKinds: [],
  ...partial,
});

const estate = buildEstate([
  { id: 'vpc', kind: 'network' },
  { id: 'sub-a', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1a' },
  { id: 'sub-b', kind: 'subnet', parent: 'vpc', zone: 'eu-west-1b' },
  { id: 'web', kind: 'instance', parent: 'sub-a', zone: 'eu-west-1a' },
  { id: 'db', kind: 'database', parent: 'sub-b', zone: 'eu-west-1b' },
]);

describe('buildPlan', () => {
  it('mirrors the containment tree when no grouping is asked for', () => {
    const plan = buildPlan({ resources: estate });
    expect(plan.nodes.map((n) => n.id)).toEqual(['vpc', 'sub-a', 'sub-b', 'web', 'db']);
    expect(plan.nodes.find((n) => n.id === 'web')?.parentId).toBe('sub-a');
    expect(plan.nodes.every((n) => n.virtual === false)).toBe(true);
  });

  it('carries zone, label and an icon ref on every node', () => {
    const node = buildPlan({ resources: estate }).nodes.find((n) => n.id === 'sub-a');
    expect(node?.zone).toBe('eu-west-1a');
    expect(node?.label).toBe('sub-a');
    expect(node?.icon).toMatch(/^[a-z0-9]+:[a-z0-9-]+$/);
  });

  it('drops resources the view filter rejects, and their edges', () => {
    const plan = buildPlan({
      resources: estate,
      relationships: [edge('web', 'db')],
      view: view({ filter: 'kind!=database' }),
    });
    expect(plan.nodes.some((n) => n.id === 'db')).toBe(false);
    expect(plan.edges).toHaveLength(0);
    expect(plan.hiddenNodes).toBe(1);
  });

  it('drops excluded kinds', () => {
    const plan = buildPlan({ resources: estate, view: view({ excludedKinds: ['database'] }) });
    expect(plan.nodes.some((n) => n.kind === 'database')).toBe(false);
  });

  it('keeps a container whose children survive the filter', () => {
    const plan = buildPlan({ resources: estate, view: view({ filter: 'kind=instance' }) });
    expect(plan.nodes.map((n) => n.id)).toContain('vpc');
    expect(plan.nodes.map((n) => n.id)).toContain('web');
  });

  it('groups by a tag into virtual containers', () => {
    const tagged = estate.map((r) => (r.kind === 'instance' || r.kind === 'database' ? { ...r, tags: { env: r.id === 'web' ? 'prod' : 'dev' } } : r));
    const plan = buildPlan({ resources: tagged, view: view({ groupBy: ['tag:env'] }) });
    const groups = plan.nodes.filter((n) => n.virtual);
    expect(groups.map((n) => n.label).sort()).toEqual(['dev', 'prod']);
    expect(plan.nodes.find((n) => n.id === 'web')?.parentId).toBe(groupNodeId('tag:env', 'prod'));
  });

  it('groups by zone', () => {
    const plan = buildPlan({ resources: estate, view: view({ groupBy: ['zone'] }) });
    expect(plan.nodes.filter((n) => n.virtual).map((n) => n.label).sort()).toEqual(['eu-west-1a', 'eu-west-1b']);
  });

  it('draws one instance per membership when grouping by security group', () => {
    const sg = makeResource({ id: 'sg-1', provider: 'aws', type: 'AWS::EC2::SecurityGroup', kind: 'security_group', name: 'sg-1' });
    const sg2 = makeResource({ id: 'sg-2', provider: 'aws', type: 'AWS::EC2::SecurityGroup', kind: 'security_group', name: 'sg-2' });
    const plan = buildPlan({
      resources: [...estate, sg, sg2],
      relationships: [makeRelationship('secured_by', 'web', 'sg-1'), makeRelationship('secured_by', 'web', 'sg-2')],
      view: view({ groupBy: ['security_group'] }),
    });
    const instances = plan.nodes.filter((n) => (n.instanceOf ?? n.id) === 'web');
    expect(instances).toHaveLength(2);
    expect(instances.every((n) => n.instanceOf === 'web')).toBe(true);
    expect(new Set(instances.map((n) => n.id)).size).toBe(2);
    expect(instances.map((n) => n.id)).toEqual(['web@sg-1', 'web@sg-2']);
  });

  /**
   * `groupBy region` used to build a virtual `eu-west-1` frame around the real
   * `eu-west-1` region node - two boxes 16 units apart with the identical title -
   * and pushed the account, which owns every region, into a `global` group as a
   * childless tile.
   */
  it('reuses the entity a key names instead of drawing a second frame around it', () => {
    const snapshot = loadLayoutFixture('snapshots/aws-small.json');
    const idOf = (kind: string): string => snapshot.resources.find((r) => r.kind === kind)?.id ?? '';
    const region = snapshot.resources.find((r) => r.kind === 'region');
    const plan = buildPlan({ resources: snapshot.resources, relationships: snapshot.relationships, view: view({ groupBy: ['region'] }) });
    expect(plan.nodes.filter((n) => n.virtual && n.label === region?.name)).toEqual([]);
    expect(plan.nodes.find((n) => n.id === idOf('network'))?.parentId).toBe(idOf('region'));
    expect(plan.nodes.find((n) => n.id === idOf('region'))?.parentId).toBe(idOf('account'));
    expect(plan.nodes.filter((n) => n.parentId === idOf('account')).map((n) => n.id)).toEqual([idOf('region')]);
  });

  /** `module` is documented, and used to resolve to a tag literally named `module`. */
  it('groups by the Terraform module the importer recorded', () => {
    const snapshot = loadLayoutFixture('snapshots/mixed-declared.json');
    const plan = buildPlan({ resources: snapshot.resources, view: view({ groupBy: ['module'] }) });
    const modules = plan.nodes.filter((n) => n.virtual).map((n) => n.label);
    expect([...new Set(modules)].sort()).toEqual(['batch', 'k8s', 'legacy', 'root']);
  });

  it('is deterministic', () => {
    expect(buildPlan({ resources: estate, view: view({ groupBy: ['zone'] }) })).toEqual(
      buildPlan({ resources: estate, view: view({ groupBy: ['zone'] }) }),
    );
  });
});
