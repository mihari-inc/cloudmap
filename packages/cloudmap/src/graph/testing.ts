// SPDX-License-Identifier: MIT

/**
 * Test-only helpers of the graph module: a compact resource factory, fixture
 * loading and fast-check arbitraries. Not exported from the package root.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import fc from 'fast-check';

import type { Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import type { Confidence, RelType } from '../model/relationship.js';
import type { ProviderId, Resource } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';

const FIXTURES_DIR = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));

/** Loads one of the repository snapshot fixtures (`aws-small`, `k8s-cluster`, `mixed-declared`). */
export const loadSnapshotFixture = (name: string): Snapshot =>
  JSON.parse(readFileSync(`${FIXTURES_DIR}${name}.json`, 'utf8')) as Snapshot;

/** The subset of a resource a test usually cares about. */
export type ResourceSpec = Partial<Resource> & Pick<Resource, 'id' | 'provider' | 'type'>;

const ZERO_HASH = '0'.repeat(64);
const OBSERVED_AT = '2026-09-01T08:00:00.000Z';

/**
 * An OBSERVED source, deliberately.
 *
 * `manual` is no longer a neutral placeholder anywhere in the engine: it is the one
 * value `../protocol/ingest-guard.ts` refuses on the wire and the one value
 * `../layout/group.ts` turns into `origin: 'drawn'` chrome on the canvas. A fixture
 * resource stands for something an agent saw, so it must not silently render as a
 * hand-drawing; a test that wants a drawing overrides `provenance` explicitly.
 */
const OBSERVED_SOURCE = 'aws-sdk';

/** Builds a structurally complete resource from a few fields (deterministic defaults). */
export const makeResource = (spec: ResourceSpec): Resource => ({
  urn: `cm:${spec.provider}:acct:global:${spec.type}:${spec.id}`,
  nativeId: spec.id,
  akas: [],
  kind: 'unknown',
  category: 'unknown',
  service: '',
  name: spec.id,
  scope: { provider: spec.provider, account: 'acct' },
  parentId: null,
  state: 'unknown',
  tags: {},
  exposure: 'unknown',
  raw: {},
  rawHash: ZERO_HASH,
  provenance: { source: OBSERVED_SOURCE, observedAt: OBSERVED_AT },
  ...spec,
});

/** Builds a relationship with a correct key. */
export const makeRelationship = (type: RelType, from: string, to: string, confidence: Confidence = 'authoritative'): Relationship => ({
  key: relationshipKey(type, from, to),
  type,
  from,
  to,
  confidence,
  source: 'manual',
});

/** A snapshot around the given resources and relationships (stats are not recomputed). */
export const makeSnapshot = (id: string, resources: readonly Resource[], relationships: readonly Relationship[] = []): Snapshot => ({
  schema: 'cloudmap.snapshot/v1',
  id,
  takenAt: OBSERVED_AT,
  kind: 'live',
  scopes: [],
  coverage: [],
  resources: [...resources],
  relationships: [...relationships],
  stats: { resources: resources.length, relationships: relationships.length, byKind: {} },
});

/** Kinds that take part in a containment chain plus a few leaf kinds. */
export const ARB_KINDS = Object.freeze([
  'organization',
  'folder',
  'account',
  'region',
  'network',
  'subnet',
  'container_cluster',
  'node_pool',
  'k8s_namespace',
  'k8s_workload',
  'k8s_pod',
  'container',
  'instance',
  'load_balancer',
  'database',
  'security_group',
  'volume',
] as const);

const ARB_PROVIDERS: readonly ProviderId[] = Object.freeze(['aws', 'azure', 'gcp', 'kubernetes']);

/** 26-character base32 resource id. */
export const arbResourceId = (): fc.Arbitrary<string> => fc.stringMatching(/^[a-z2-7]{26}$/);

const arbTags = (): fc.Arbitrary<Record<string, string>> =>
  fc.dictionary(fc.constantFrom('env', 'app', 'service', 'team'), fc.constantFrom('prod', 'web', 'api', 'checkout'), { maxKeys: 3 });

/**
 * A set of resources whose `parentId`, `placement` and `scope` point at other
 * members of the same set (or at nothing), so containment has real work to do.
 */
export const arbResourceSet = (): fc.Arbitrary<Resource[]> =>
  fc
    .uniqueArray(arbResourceId(), { minLength: 1, maxLength: 24 })
    .chain((ids) =>
      fc.tuple(
        ...ids.map((id) =>
          fc.record({
            provider: fc.constantFrom(...ARB_PROVIDERS),
            kind: fc.constantFrom(...ARB_KINDS),
            account: fc.constantFrom('a1', 'a2'),
            region: fc.option(fc.constantFrom('eu-west-1', 'us-east-1'), { nil: undefined }),
            parent: fc.option(fc.constantFrom(...ids), { nil: null }),
            networkId: fc.option(fc.constantFrom(...ids), { nil: undefined }),
            subnetId: fc.option(fc.constantFrom(...ids), { nil: undefined }),
            tags: arbTags(),
            state: fc.constantFrom('running', 'stopped', 'unknown'),
          }).map((r) =>
            makeResource({
              id,
              provider: r.provider,
              type: `${r.provider}:${r.kind}`,
              kind: r.kind,
              parentId: r.parent,
              tags: r.tags,
              state: r.state,
              scope: { provider: r.provider, account: r.account, ...(r.region === undefined ? {} : { region: r.region }) },
              placement: {
                ...(r.networkId === undefined ? {} : { networkId: r.networkId }),
                ...(r.subnetId === undefined ? {} : { subnetId: r.subnetId }),
              },
            }),
          ),
        ),
      ),
    );

/** Random relationships between members of `ids`. */
export const arbRelationships = (ids: readonly string[]): fc.Arbitrary<Relationship[]> =>
  fc
    .uniqueArray(
      fc.record({
        type: fc.constantFrom<RelType>('contains', 'member_of', 'routes_to', 'secured_by', 'runs_on'),
        from: fc.constantFrom(...ids),
        to: fc.constantFrom(...ids),
      }),
      { maxLength: 30, selector: (r) => relationshipKey(r.type, r.from, r.to) },
    )
    .map((rows) => rows.map((r) => makeRelationship(r.type, r.from, r.to)));

/** A snapshot with random resources and relationships. */
export const arbSnapshot = (): fc.Arbitrary<Snapshot> =>
  arbResourceSet().chain((resources) =>
    fc
      .tuple(fc.stringMatching(/^[0-9a-f]{64}$/), arbRelationships(resources.map((r) => r.id)))
      .map(([id, relationships]) => makeSnapshot(id, resources, relationships)),
  );

const arbRawEdit = (): fc.Arbitrary<unknown> =>
  fc.oneof(
    fc.constant({}),
    fc.record({ rules: fc.array(fc.record({ port: fc.constantFrom(22, 80, 443), cidr: fc.constantFrom('0.0.0.0/0', '10.0.0.0/8') }), { maxLength: 3 }) }),
    fc.record({ CidrBlock: fc.constantFrom('10.0.0.0/16', '10.1.0.0/16'), tags: fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 3 }) }),
  );

/** A copy of `resource` with random edits to the fields a diff looks at. */
const arbEditedResource = (resource: Resource): fc.Arbitrary<Resource> =>
  fc
    .record({
      state: fc.constantFrom<Resource['state']>('running', 'stopped', 'terminated'),
      tags: arbTags(),
      raw: arbRawEdit(),
      akas: fc.uniqueArray(fc.constantFrom('i-1', 'i-2', '10.0.0.1', '10.0.0.2'), { maxLength: 3 }),
      keep: fc.boolean(),
    })
    .map(({ keep, ...edit }) => (keep ? resource : { ...resource, ...edit, rawHash: edit.raw === resource.raw ? resource.rawHash : 'f'.repeat(64) }));

/**
 * `[a, b]` where `b` is a mutation of `a`: some resources dropped, some added,
 * some edited, rows shuffled, relationships partly replaced — so a diff has
 * every category populated and shared ids to compute deltas over.
 */
export const arbSnapshotPair = (): fc.Arbitrary<[Snapshot, Snapshot]> =>
  arbSnapshot().chain((a) =>
    fc
      .tuple(
        fc.shuffledSubarray(a.resources),
        fc.tuple(...a.resources.map(arbEditedResource)),
        arbResourceSet(),
        fc.stringMatching(/^[0-9a-f]{64}$/),
        fc.shuffledSubarray(a.relationships),
      )
      .chain(([kept, edited, fresh, id, keptRels]) => {
        const keptIds = new Set(kept.map((r) => r.id));
        const survivors = edited.filter((r) => keptIds.has(r.id));
        const added = fresh.filter((r) => !keptIds.has(r.id));
        const resources = [...survivors, ...added];
        return arbRelationships(resources.map((r) => r.id)).map(
          (newRels): [Snapshot, Snapshot] => [a, makeSnapshot(id, resources, [...keptRels, ...newRels].filter((r, i, all) => all.findIndex((o) => o.key === r.key) === i))],
        );
      }),
  );

/** Structural deep clone used to assert that inputs were not mutated. */
export const deepClone = <T>(value: T): T => structuredClone(value);
