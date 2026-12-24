// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { typeKeyOf } from '../model/ids.js';
import type { ProviderId, Resource } from '../model/resource.js';
import { AWS_KIND_MAP, AWS_SYNTHETIC_TYPES, AWS_TYPES, AZURE_TYPES, GCP_TYPES, K8S_TYPES, normaliseType } from '../registry/index.js';
import {
  CONTAINMENT_CHAINS,
  applyContainment,
  buildContainment,
  canContainKind,
  containmentLevelOf,
  containmentRank,
  containsEdges,
  isLegalParent,
  legalParentKinds,
  levelOf,
} from './containment.js';
import type { ChainLevel, ContainmentMap } from './containment.js';
import { arbRelationships, arbResourceSet, deepClone, loadSnapshotFixture, makeRelationship, makeResource } from './testing.js';

const withoutHints = (resources: readonly Resource[]): Resource[] => resources.map((r) => ({ ...r, parentId: null }));
const parentsOf = (resources: readonly Resource[]): ContainmentMap => new Map(resources.map((r) => [r.id, r.parentId]));

/** Follows parents from `id`; returns the ids visited, repeating the first id seen twice when there is a cycle. */
const chainFrom = (map: ContainmentMap, id: string): string[] => {
  const seen: string[] = [];
  let cursor: string | null = id;
  while (cursor !== null && !seen.includes(cursor)) {
    seen.push(cursor);
    cursor = map.get(cursor) ?? null;
  }
  return cursor === null ? seen : [...seen, cursor];
};

/** `true` when following parents from `id` reaches a root without revisiting an id. */
const isAcyclicFrom = (map: ContainmentMap, id: string): boolean => {
  const chain = chainFrom(map, id);
  return new Set(chain).size === chain.length;
};

describe('buildContainment on the repository fixtures', () => {
  it('aws-small: account > region > vpc > subnet > eni-bearing leaves, from scope/placement facts alone', () => {
    const aws = loadSnapshotFixture('aws-small');
    const map = buildContainment(withoutHints(aws.resources), aws.relationships);
    expect(map).toEqual(parentsOf(aws.resources));
  });

  it('aws-small: the ALB stays in its placement subnet even though it is member_of a second subnet', () => {
    const aws = loadSnapshotFixture('aws-small');
    const map = buildContainment(withoutHints(aws.resources), aws.relationships);
    expect(map.get('dhciylseajwmzi6jlu26imjj7j')).toBe('v54nu3hyv4yowdx75e6iggqb42');
  });

  it('k8s-cluster: cluster > namespace > deployment > replicaset > pod > container; node under the cluster; pod never under its node', () => {
    const k8s = loadSnapshotFixture('k8s-cluster');
    // What a Kubernetes normalizer states besides ownerReferences: metadata.namespace and pod.spec.containers.
    const namespaceEdges = k8s.resources
      .filter((r) => ['apps/v1/Deployment', 'v1/Service', 'networking.k8s.io/v1/Ingress'].includes(r.type))
      .map((r) => makeRelationship('contains', '5wde6ws5bnqphxdklgjqlu6zdk', r.id));
    const containerEdge = makeRelationship('contains', 'ea62cp2achibxr65m3zfjn5ug7', 'e3g7yy3otcltpuk2ln26ieods3');
    const map = buildContainment(withoutHints(k8s.resources), [...k8s.relationships, ...namespaceEdges, containerEdge]);
    expect(map).toEqual(parentsOf(k8s.resources));
    expect(map.get('ea62cp2achibxr65m3zfjn5ug7')).not.toBe('ibdd6keoqe4nudyenaeapydqg4');
  });

  it('is idempotent: re-running on already-parented fixtures changes nothing', () => {
    for (const name of ['aws-small', 'k8s-cluster', 'mixed-declared']) {
      const snap = loadSnapshotFixture(name);
      expect(buildContainment(snap.resources, snap.relationships)).toEqual(parentsOf(snap.resources));
    }
  });
});

const aws = (id: string, type: string, kind: string, extra: Partial<Resource> = {}): Resource =>
  makeResource({ id, provider: 'aws', type, kind, scope: { provider: 'aws', account: '111', region: 'eu-west-1' }, ...extra });

describe('buildContainment per-provider chains', () => {
  it('AWS ECS: cluster > service > task wins over the subnet the task has an ENI in', () => {
    const region = aws('reg', 'cm::Region', 'region');
    const vpc = aws('vpc', 'AWS::EC2::VPC', 'network');
    const subnet = aws('sub', 'AWS::EC2::Subnet', 'subnet', { placement: { networkId: 'vpc' } });
    const cluster = aws('ecs', 'AWS::ECS::Cluster', 'container_cluster');
    const service = aws('svc', 'AWS::ECS::Service', 'k8s_workload', { placement: { networkId: 'vpc', subnetId: 'sub' } });
    const task = aws('task', 'AWS::ECS::Task', 'k8s_pod', { placement: { networkId: 'vpc', subnetId: 'sub' } });
    const rels = [makeRelationship('contains', 'ecs', 'svc'), makeRelationship('contains', 'svc', 'task')];
    const map = buildContainment([region, vpc, subnet, cluster, service, task], rels);
    expect(map.get('ecs')).toBe('reg');
    expect(map.get('svc')).toBe('ecs');
    expect(map.get('task')).toBe('svc');
    expect(map.get('sub')).toBe('vpc');
  });

  it('AWS EKS: nodegroup > cluster via member_of; the cluster sits in its VPC', () => {
    const vpc = aws('vpc', 'AWS::EC2::VPC', 'network');
    const cluster = aws('eks', 'AWS::EKS::Cluster', 'container_cluster', { placement: { networkId: 'vpc' } });
    const ng = aws('ng', 'AWS::EKS::Nodegroup', 'node_pool', { placement: { networkId: 'vpc' } });
    const map = buildContainment([vpc, cluster, ng], [makeRelationship('member_of', 'ng', 'eks')]);
    expect(map.get('eks')).toBe('vpc');
    expect(map.get('ng')).toBe('eks');
  });

  it('AWS: IAM lives in the `global` pseudo-region, organisation > organisational unit > account', () => {
    const org = makeResource({ id: 'org', provider: 'aws', type: 'AWS::Organizations::Organization', kind: 'organization', scope: { provider: 'aws', account: '000' } });
    const ou = makeResource({ id: 'ou', provider: 'aws', type: 'AWS::Organizations::OrganizationalUnit', kind: 'folder', scope: { provider: 'aws', account: '000' }, parentId: 'org' });
    const account = makeResource({ id: 'acc', provider: 'aws', type: 'AWS::Organizations::Account', kind: 'account', scope: { provider: 'aws', account: '111' }, parentId: 'ou' });
    const global = makeResource({ id: 'glob', provider: 'aws', type: 'cm::Region', kind: 'region', name: 'global', nativeId: 'global', scope: { provider: 'aws', account: '111' } });
    const role = makeResource({ id: 'role', provider: 'aws', type: 'AWS::IAM::Role', kind: 'iam_role', scope: { provider: 'aws', account: '111' } });
    const map = buildContainment([org, ou, account, global, role]);
    expect([...map.entries()]).toEqual([
      ['org', null],
      ['ou', 'org'],
      ['acc', 'ou'],
      ['glob', 'acc'],
      ['role', 'glob'],
    ]);
  });

  it('Azure: tenant > subscription > resource group > vnet > subnet > nic by ARM id prefix', () => {
    const az = (id: string, type: string, nativeId: string, kind = 'unknown'): Resource =>
      makeResource({ id, provider: 'azure', type, kind, nativeId, scope: { provider: 'azure', account: 'sub1' } });
    const sub = '/subscriptions/sub1';
    const rg = `${sub}/resourcegroups/rg1`;
    const vnet = `${rg}/providers/microsoft.network/virtualnetworks/vnet1`;
    const subnet = `${vnet}/subnets/default`;
    const nic = `${rg}/providers/microsoft.network/networkinterfaces/nic1`;
    const resources = [
      az('t', 'microsoft.resources/tenants', '/tenants/t1'),
      az('s', 'microsoft.resources/subscriptions', sub),
      az('g', 'microsoft.resources/subscriptions/resourcegroups', rg),
      az('v', 'microsoft.network/virtualnetworks', vnet),
      az('n', 'microsoft.network/virtualnetworks/subnets', subnet),
      az('i', 'microsoft.network/networkinterfaces', nic),
      az('vm', 'microsoft.compute/virtualmachines', `${rg}/providers/microsoft.compute/virtualmachines/vm1`),
    ];
    const map = buildContainment(resources, [makeRelationship('contains', 't', 's'), makeRelationship('contains', 'n', 'i')]);
    expect(map.get('s')).toBe('t');
    expect(map.get('g')).toBe('s');
    expect(map.get('v')).toBe('g');
    expect(map.get('n')).toBe('v');
    expect(map.get('i')).toBe('n');
    expect(map.get('vm')).toBe('g');
  });

  it('GCP: organisation > folder > folder > project > network > subnetwork > instance', () => {
    const g = (id: string, type: string, parentId: string | null = null, extra: Partial<Resource> = {}): Resource =>
      makeResource({ id, provider: 'gcp', type, parentId, scope: { provider: 'gcp', account: 'proj' }, ...extra });
    const resources = [
      g('o', 'cloudresourcemanager.googleapis.com/Organization'),
      g('f1', 'cloudresourcemanager.googleapis.com/Folder', 'o'),
      g('f2', 'cloudresourcemanager.googleapis.com/Folder', 'f1'),
      g('p', 'cloudresourcemanager.googleapis.com/Project', 'f2'),
      g('net', 'compute.googleapis.com/Network'),
      g('sn', 'compute.googleapis.com/Subnetwork', null, { placement: { networkId: 'net' } }),
      g('vm', 'compute.googleapis.com/Instance', null, { placement: { networkId: 'net', subnetId: 'sn' } }),
    ];
    const map = buildContainment(resources);
    expect([...map.values()]).toEqual([null, 'o', 'f1', 'f2', 'p', 'net', 'sn']);
  });

  it('ranks by type first and by kind second', () => {
    expect(containmentRank(makeResource({ id: 'a', provider: 'kubernetes', type: 'apps/v1/Deployment', kind: 'k8s_workload' }))).toBeLessThan(
      containmentRank(makeResource({ id: 'b', provider: 'kubernetes', type: 'apps/v1/ReplicaSet', kind: 'k8s_workload' })) ?? -1,
    );
    expect(containmentRank(makeResource({ id: 'c', provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance' }))).toBeUndefined();
    expect(containmentRank(makeResource({ id: 'd', provider: 'terraform', type: 'terraform:random_pet', kind: 'account' }))).toBeUndefined();
    expect(Object.isFrozen(CONTAINMENT_CHAINS)).toBe(true);
  });
});

describe('buildContainment candidate rules', () => {
  it('rejects parents that are not containers (an instance member_of an auto scaling group stays in its subnet)', () => {
    const subnet = aws('sub', 'AWS::EC2::Subnet', 'subnet');
    const asg = aws('asg', 'AWS::AutoScaling::AutoScalingGroup', 'instance_group');
    const vm = aws('vm', 'AWS::EC2::Instance', 'instance', { placement: { subnetId: 'sub' } });
    const map = buildContainment([subnet, asg, vm], [makeRelationship('member_of', 'vm', 'asg')]);
    expect(map.get('vm')).toBe('sub');
    expect(map.get('asg')).toBeNull();
  });

  it('rejects cross-provider parents and parents outside the resource set', () => {
    const eks = aws('eks', 'AWS::EKS::Cluster', 'container_cluster');
    const node = makeResource({ id: 'node', provider: 'kubernetes', type: 'v1/Node', kind: 'k8s_node', parentId: 'eks', scope: { provider: 'kubernetes', account: 'uid' } });
    const pod = makeResource({ id: 'pod', provider: 'kubernetes', type: 'v1/Pod', kind: 'k8s_pod', parentId: 'ghost', scope: { provider: 'kubernetes', account: 'uid' } });
    const map = buildContainment([eks, node, pod]);
    expect(map.get('node')).toBeNull();
    expect(map.get('pod')).toBeNull();
  });

  it('prefers the deepest candidate, then the hint, then contains edges, then placement, then member_of', () => {
    const vpc = aws('vpc', 'AWS::EC2::VPC', 'network');
    const subA = aws('a', 'AWS::EC2::Subnet', 'subnet', { placement: { networkId: 'vpc' } });
    const subB = aws('b', 'AWS::EC2::Subnet', 'subnet', { placement: { networkId: 'vpc' } });
    const subC = aws('c', 'AWS::EC2::Subnet', 'subnet', { placement: { networkId: 'vpc' } });
    const lambda = aws('fn', 'AWS::Lambda::Function', 'function', { parentId: 'a', placement: { networkId: 'vpc', subnetId: 'b' } });
    const rels = [makeRelationship('contains', 'c', 'fn'), makeRelationship('member_of', 'fn', 'b')];
    const all = [vpc, subA, subB, subC, lambda];
    expect(buildContainment(all, rels).get('fn')).toBe('a');
    expect(buildContainment([vpc, subA, subB, subC, { ...lambda, parentId: null }], rels).get('fn')).toBe('c');
    expect(buildContainment([vpc, subA, subB, subC, { ...lambda, parentId: null }], [rels[1]!]).get('fn')).toBe('b');
    expect(buildContainment([vpc, subA, subB, subC, { ...lambda, parentId: null, placement: { networkId: 'vpc' } }]).get('fn')).toBe('vpc');
  });

  it('breaks a cycle among nestable folders deterministically', () => {
    const g = (id: string, parentId: string): Resource =>
      makeResource({ id, provider: 'gcp', type: 'cloudresourcemanager.googleapis.com/Folder', kind: 'folder', parentId, scope: { provider: 'gcp', account: 'p' } });
    const map = buildContainment([g('x', 'y'), g('y', 'z'), g('z', 'x')]);
    const roots = [...map.values()].filter((p) => p === null);
    expect(roots).toHaveLength(1);
    for (const id of ['x', 'y', 'z']) expect(isAcyclicFrom(map, id)).toBe(true);
    expect(map.get('x')).toBeNull();
  });

  it('never mutates its inputs and returns one entry per resource in input order', () => {
    const snap = loadSnapshotFixture('aws-small');
    const resources = withoutHints(snap.resources);
    const before = deepClone(resources);
    const relsBefore = deepClone(snap.relationships);
    const map = buildContainment(resources, snap.relationships);
    expect(resources).toEqual(before);
    expect(snap.relationships).toEqual(relsBefore);
    expect([...map.keys()]).toEqual(resources.map((r) => r.id));
  });
});

describe('applyContainment / containsEdges', () => {
  it('writes parentId into fresh resource objects and emits one `contains` edge per parented resource', () => {
    const snap = loadSnapshotFixture('k8s-cluster');
    const stripped = withoutHints(snap.resources);
    const map = parentsOf(snap.resources);
    const applied = applyContainment(stripped, map);
    expect(applied.map((r) => r.parentId)).toEqual(snap.resources.map((r) => r.parentId));
    expect(stripped.every((r) => r.parentId === null)).toBe(true);
    expect(applied[0]).not.toBe(stripped[0]);

    const edges = containsEdges(applied, map);
    expect(edges).toHaveLength(snap.resources.filter((r) => r.parentId !== null).length);
    expect(edges[0]).toMatchObject({ type: 'contains', from: 'qohcc5ii7ucn3kjvfho7fhqgzi', to: '5wde6ws5bnqphxdklgjqlu6zdk', confidence: 'authoritative', source: 'k8s-api' });
    expect(edges.every((e) => e.key === `contains|${e.from}|${e.to}`)).toBe(true);
    expect(containsEdges(applied, map, { confidence: 'declared' }).every((e) => e.confidence === 'declared')).toBe(true);
  });
});

describe('buildContainment properties (fast-check)', () => {
  const chainInvariant = (resources: readonly Resource[], map: ContainmentMap): void => {
    const byId = new Map(resources.map((r) => [r.id, r]));
    for (const [id, parentId] of map) {
      if (parentId === null) continue;
      const child = byId.get(id)!;
      const parent = byId.get(parentId);
      expect(parent).toBeDefined();
      expect(parent!.provider).toBe(child.provider);
      const pr = containmentRank(parent!);
      const cr = containmentRank(child) ?? Number.POSITIVE_INFINITY;
      expect(pr).toBeDefined();
      expect(pr!).toBeLessThanOrEqual(cr);
      if (pr === cr) expect(child.kind).toBe('folder');
    }
  };

  it('is a forest: every resource has one entry, parents exist, ranks decrease, no cycles', () => {
    fc.assert(
      fc.property(
        arbResourceSet().chain((resources) => fc.tuple(fc.constant(resources), arbRelationships(resources.map((r) => r.id)))),
        ([resources, relationships]) => {
          const map = buildContainment(resources, relationships);
          expect(map.size).toBe(resources.length);
          chainInvariant(resources, map);
          for (const r of resources) expect(isAcyclicFrom(map, r.id)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('is deterministic and independent of relationship order', () => {
    fc.assert(
      fc.property(
        arbResourceSet().chain((resources) => fc.tuple(fc.constant(resources), arbRelationships(resources.map((r) => r.id)))),
        ([resources, relationships]) => {
          const a = buildContainment(resources, relationships);
          const b = buildContainment(resources, [...relationships].reverse());
          expect([...a.entries()]).toEqual([...b.entries()]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

/**
 * The `availability_zone` level exists FOR BLUEPRINTS ONLY (BUILDER.md decision 1).
 * These three tests are the proof that adding it to the aws/azure/gcp chains left every
 * observation alone: the kind is unreachable from a collector or an importer, and the
 * rank it shifted is only ever read as an ORDER.
 */
describe('the availability_zone chain level is blueprint-only', () => {
  it('sits between the region and the network on aws, azure and gcp, and on neither kubernetes nor terraform', () => {
    const kindsOf = (provider: ProviderId): readonly (readonly string[])[] => CONTAINMENT_CHAINS[provider].map((l) => l.kinds ?? []);
    const zoneIndex = (provider: ProviderId): number => kindsOf(provider).findIndex((kinds) => kinds.includes('availability_zone'));
    const indexOfKind = (provider: ProviderId, kind: string): number => kindsOf(provider).findIndex((kinds) => kinds.includes(kind));

    for (const provider of ['aws', 'azure', 'gcp'] as const) {
      // Immediately outside the network everywhere; only the aws chain has a region level for it to sit inside.
      expect(zoneIndex(provider), provider).toBe(indexOfKind(provider, 'network') - 1);
      expect(zoneIndex(provider), provider).toBeGreaterThan(indexOfKind(provider, 'region'));
    }
    expect(indexOfKind('aws', 'region')).toBe(3);
    expect(indexOfKind('azure', 'region')).toBe(-1);
    expect(indexOfKind('gcp', 'region')).toBe(-1);
    // A Kubernetes cluster has no zone level in this model, and the terraform chain is empty on purpose.
    expect(zoneIndex('kubernetes')).toBe(-1);
    expect(zoneIndex('terraform')).toBe(-1);
    expect(CONTAINMENT_CHAINS.terraform).toHaveLength(0);
  });

  it('is produced by no registry row and by no fixture resource, so nothing observed can reach the level', () => {
    for (const table of [AWS_TYPES, AWS_SYNTHETIC_TYPES, AZURE_TYPES, GCP_TYPES, K8S_TYPES]) {
      expect(table.filter((row) => row.kind === 'availability_zone')).toEqual([]);
    }
    expect(Object.values(AWS_KIND_MAP)).not.toContain('availability_zone');
    for (const name of ['aws-small', 'k8s-cluster', 'mixed-declared']) {
      expect(loadSnapshotFixture(name).resources.filter((r) => r.kind === 'availability_zone'), name).toEqual([]);
    }
  });

  it('ranks every discovered resource exactly as the chains without the level did', () => {
    // The chains as they read before the level was inserted.
    const before: Readonly<Record<string, readonly ChainLevel[]>> = Object.fromEntries(
      Object.entries(CONTAINMENT_CHAINS).map(([provider, levels]) => [provider, levels.filter((l) => !(l.kinds ?? []).includes('availability_zone'))]),
    );
    const rankBefore = (resource: Resource): number | undefined => {
      const levels = before[resource.provider] ?? [];
      const typeKey = typeKeyOf(resource.provider, normaliseType(resource.provider, resource.type));
      const byType = levels.findIndex((l) => l.types?.includes(typeKey) ?? false);
      const index = byType >= 0 ? byType : levels.findIndex((l) => l.kinds?.includes(resource.kind) ?? false);
      return index >= 0 ? index : undefined;
    };
    const order = (rank: number | undefined): number => rank ?? Number.POSITIVE_INFINITY;

    const observed = ['aws-small', 'k8s-cluster', 'mixed-declared'].flatMap((name) => loadSnapshotFixture(name).resources);
    for (const resource of observed) {
      // Container or leaf is answered the same way, which is what `buildContainment` filters on.
      expect(containmentRank(resource) === undefined, resource.id).toBe(rankBefore(resource) === undefined);
    }
    // And the only other thing the algorithm asks a rank is how it compares to another one.
    for (const a of observed) {
      for (const b of observed) {
        if (a.provider !== b.provider) continue;
        const now = Math.sign(order(containmentRank(a)) - order(containmentRank(b)));
        const then = Math.sign(order(rankBefore(a)) - order(rankBefore(b)));
        expect(now, `${a.id} vs ${b.id}`).toBe(then);
      }
    }
  });
});

/**
 * The kind-only projection the blueprint builder drags against: a palette entry is a
 * KIND, it has no `Resource` to hand to `isLegalParent`.
 */
describe('containmentLevelOf / canContainKind / legalParentKinds', () => {
  it('containmentLevelOf answers by kind, outermost first, and is undefined for a leaf', () => {
    expect(containmentLevelOf('aws', 'region')).toBe(3);
    expect(containmentLevelOf('aws', 'availability_zone')).toBe(4);
    expect(containmentLevelOf('aws', 'network')).toBe(5);
    expect(containmentLevelOf('aws', 'organization')).toBe(0);
    expect(containmentLevelOf('aws', 'instance')).toBeUndefined();
    expect(containmentLevelOf('aws', 'security_group')).toBeUndefined();
    expect(containmentLevelOf('aws', 'not-a-kind')).toBeUndefined();
    // Kubernetes has no zone level, so there the kind is a leaf like any other.
    expect(containmentLevelOf('kubernetes', 'availability_zone')).toBeUndefined();
  });

  it('keeps the nestable semantics: a folder goes in a folder, a region does not go in a region', () => {
    expect(canContainKind('aws', 'folder', 'folder')).toBe(true);
    expect(canContainKind('gcp', 'folder', 'folder')).toBe(true);
    expect(canContainKind('aws', 'region', 'region')).toBe(false);
    expect(canContainKind('aws', 'subnet', 'subnet')).toBe(false);
  });

  it('accepts only a shallower parent', () => {
    expect(canContainKind('aws', 'region', 'availability_zone')).toBe(true);
    expect(canContainKind('aws', 'availability_zone', 'network')).toBe(true);
    expect(canContainKind('aws', 'network', 'subnet')).toBe(true);
    expect(canContainKind('aws', 'network', 'availability_zone')).toBe(false);
    expect(canContainKind('aws', 'subnet', 'network')).toBe(false);
    expect(canContainKind('azure', 'resource_group', 'availability_zone')).toBe(true);
    expect(canContainKind('gcp', 'account', 'availability_zone')).toBe(true);
  });

  it('a kind on no level is a LEAF: it goes in any container, and it holds nothing', () => {
    for (const container of ['organization', 'folder', 'account', 'region', 'availability_zone', 'network', 'subnet', 'container_cluster']) {
      expect(canContainKind('aws', container, 'instance'), container).toBe(true);
      expect(canContainKind('aws', container, 'security_group'), container).toBe(true);
    }
    for (const leaf of ['instance', 'security_group', 'volume', 'database']) {
      expect(canContainKind('aws', leaf, 'instance'), leaf).toBe(false);
      expect(canContainKind('aws', leaf, 'subnet'), leaf).toBe(false);
      expect(canContainKind('aws', leaf, leaf), leaf).toBe(false);
    }
  });

  it('legalParentKinds lists the chain kinds that may hold a child, outermost first', () => {
    expect(legalParentKinds('aws', 'availability_zone')).toEqual(['organization', 'folder', 'account', 'region']);
    expect(legalParentKinds('aws', 'network')).toEqual(['organization', 'folder', 'account', 'region', 'availability_zone']);
    expect(legalParentKinds('aws', 'folder')).toEqual(['organization', 'folder']);
    expect(legalParentKinds('aws', 'organization')).toEqual([]);
    // A leaf may sit in every container the chain names.
    expect(legalParentKinds('aws', 'instance')).toEqual([
      'organization',
      'folder',
      'account',
      'region',
      'availability_zone',
      'network',
      'subnet',
      'container_cluster',
      'k8s_workload',
      'node_pool',
      'k8s_pod',
    ]);
  });

  it('a provider with an empty chain states nothing, so it refuses nothing', () => {
    expect(legalParentKinds('terraform', 'instance')).toEqual([]);
    expect(canContainKind('terraform', 'instance', 'network')).toBe(true);
    expect(canContainKind('terraform', 'subnet', 'network')).toBe(true);
  });

  it('agrees with isLegalParent, which answers the same question about two resources', () => {
    const region = aws('reg', 'cm::Region', 'region');
    const vpc = aws('vpc', 'AWS::EC2::VPC', 'network');
    const vm = aws('vm', 'AWS::EC2::Instance', 'instance');
    expect(isLegalParent(region, vpc)).toBe(canContainKind('aws', 'region', 'network'));
    expect(isLegalParent(vpc, region)).toBe(canContainKind('aws', 'network', 'region'));
    expect(isLegalParent(vpc, vm)).toBe(canContainKind('aws', 'network', 'instance'));
    expect(isLegalParent(vm, vpc)).toBe(canContainKind('aws', 'instance', 'network'));
    // Resource-level extras the kind-only predicate cannot know about.
    expect(isLegalParent(vpc, vpc)).toBe(false);
    expect(isLegalParent(vpc, makeResource({ id: 'g', provider: 'gcp', type: 'compute.googleapis.com/Instance', kind: 'instance' }))).toBe(false);
    expect(levelOf(region)?.region).toBe(true);
    expect(levelOf(vm)).toBeUndefined();
  });
});
