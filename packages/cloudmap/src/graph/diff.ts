// SPDX-License-Identifier: MIT

/**
 * Snapshot diffing: set arithmetic on resource ids and relationship keys, plus
 * a jsondiffpatch delta per changed resource over its comparable projection
 * (the resource without `provenance`, so timestamps never register as change).
 */
import { create } from 'jsondiffpatch';
import type { Delta } from 'jsondiffpatch';

import { canonicalJson } from '../model/ids.js';
import type { Resource } from '../model/resource.js';
import type { Snapshot, SnapshotDiff } from '../model/snapshot.js';

/** The part of a resource that participates in a diff. */
export type ComparableResource = Omit<Resource, 'provenance'>;

/** What {@link diffSnapshots} needs from a snapshot. */
export type DiffableSnapshot = Pick<Snapshot, 'id' | 'resources' | 'relationships'>;

const patcher = create({
  arrays: { detectMove: false },
  cloneDiffValues: true,
  objectHash: (item: object) => canonicalJson(item),
});

/** Drops `provenance`; everything else (normalised fields, `raw`, `rawHash`) is compared. */
export const comparableResource = (resource: Resource): ComparableResource => {
  const { provenance: _provenance, ...rest } = resource;
  return rest;
};

/** jsondiffpatch delta between two resources' comparable projections; `undefined` when equal. */
export const resourceDelta = (a: Resource, b: Resource): Delta =>
  patcher.diff(comparableResource(a), comparableResource(b));

/** Applies a delta from {@link diffSnapshots} to a comparable projection; the input is not modified. */
export const applyResourceDelta = (comparable: ComparableResource, delta: unknown): unknown =>
  patcher.patch(structuredClone(comparable), delta as Delta);

const sorted = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

const difference = (left: ReadonlySet<string>, right: ReadonlySet<string>): string[] => sorted([...left].filter((id) => !right.has(id)));

const changedResources = (a: DiffableSnapshot, b: DiffableSnapshot): SnapshotDiff['changed'] => {
  const before = new Map(a.resources.map((r) => [r.id, r]));
  return b.resources
    .filter((r) => before.has(r.id))
    .flatMap((after) => {
      const delta = resourceDelta(before.get(after.id) as Resource, after);
      return delta === undefined ? [] : [{ id: after.id, delta }];
    })
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
};

/**
 * Difference from `a` (older) to `b` (newer): added / removed resource ids,
 * changed resources with their delta, added / removed relationship keys. All
 * lists are sorted and duplicate-free; `diffSnapshots(a, a)` is empty.
 */
export const diffSnapshots = (a: DiffableSnapshot, b: DiffableSnapshot): SnapshotDiff => {
  const idsA = new Set(a.resources.map((r) => r.id));
  const idsB = new Set(b.resources.map((r) => r.id));
  const relsA = new Set(a.relationships.map((r) => r.key));
  const relsB = new Set(b.relationships.map((r) => r.key));
  return {
    from: a.id,
    to: b.id,
    added: difference(idsB, idsA),
    removed: difference(idsA, idsB),
    changed: changedResources(a, b),
    relAdded: difference(relsB, relsA),
    relRemoved: difference(relsA, relsB),
  };
};

/** The diff in the other direction: `reverseSnapshotDiff(diffSnapshots(a, b))` equals `diffSnapshots(b, a)`. */
export const reverseSnapshotDiff = (diff: SnapshotDiff): SnapshotDiff => ({
  from: diff.to,
  to: diff.from,
  added: [...diff.removed],
  removed: [...diff.added],
  changed: diff.changed.map((c) => ({ id: c.id, delta: patcher.reverse(c.delta as Delta) })),
  relAdded: [...diff.relRemoved],
  relRemoved: [...diff.relAdded],
});
