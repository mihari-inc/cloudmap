// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Snapshot } from '../model/snapshot.js';
import { applyResourceDelta, comparableResource, diffSnapshots, reverseSnapshotDiff } from './diff.js';
import { arbSnapshot, arbSnapshotPair, deepClone, loadSnapshotFixture, makeRelationship, makeResource, makeSnapshot } from './testing.js';

const EMPTY = { added: [], removed: [], changed: [], relAdded: [], relRemoved: [] };

describe('diffSnapshots on fixtures', () => {
  const aws = loadSnapshotFixture('aws-small');

  it('diff(a, a) is empty and carries both ids', () => {
    expect(diffSnapshots(aws, aws)).toEqual({ from: aws.id, to: aws.id, ...EMPTY });
  });

  it('ignores provenance / timestamps: a fresh push of the same estate is not a change', () => {
    const later: Snapshot = {
      ...aws,
      id: 'b'.repeat(64),
      takenAt: '2026-09-02T08:00:00.000Z',
      resources: aws.resources.map((r) => ({ ...r, provenance: { ...r.provenance, observedAt: '2026-09-02T08:00:00.000Z', lastSeenAt: '2026-09-02T08:00:00.000Z' } })),
      relationships: aws.relationships.map((r) => ({ ...r, provenance: { observedAt: '2026-09-02T08:00:00.000Z' } })),
    };
    expect(diffSnapshots(aws, later)).toEqual({ from: aws.id, to: later.id, ...EMPTY });
  });

  it('reports added, removed, changed resources and relationship keys, sorted', () => {
    const [account, region, vpc, subnetA, ...rest] = aws.resources;
    const extra = makeResource({ id: 'zzzzzzzzzzzzzzzzzzzzzzzzzz', provider: 'aws', type: 'AWS::S3::Bucket', kind: 'bucket' });
    const changedVpc = { ...vpc!, tags: { ...vpc!.tags, owner: 'platform' }, raw: { CidrBlock: '10.1.0.0/16' }, rawHash: 'f'.repeat(64) };
    const stoppedInstance = rest.map((r) => (r.kind === 'instance' && r.name === 'web-1' ? { ...r, state: 'stopped' as const } : r));
    const newRel = makeRelationship('secured_by', 'zzzzzzzzzzzzzzzzzzzzzzzzzz', 'fucoj26qbc4gz5d5qfcw2w24tf');
    const b = makeSnapshot('c'.repeat(64), [account!, region!, changedVpc, extra, ...stoppedInstance], [...aws.relationships.slice(1), newRel]);

    const diff = diffSnapshots(aws, b);
    expect(diff.from).toBe(aws.id);
    expect(diff.to).toBe(b.id);
    expect(diff.added).toEqual(['zzzzzzzzzzzzzzzzzzzzzzzzzz']);
    expect(diff.removed).toEqual([subnetA!.id]);
    expect(diff.changed.map((c) => c.id)).toEqual([vpc!.id, '6ypuex6yd2m3vbyu73g3nnxfh5'].sort());
    expect(diff.relAdded).toEqual([newRel.key]);
    expect(diff.relRemoved).toEqual([aws.relationships[0]!.key]);

    const vpcDelta = diff.changed.find((c) => c.id === vpc!.id)!.delta as Record<string, unknown>;
    expect(vpcDelta['tags']).toEqual({ owner: ['platform'] });
    expect(vpcDelta['rawHash']).toEqual([vpc!.rawHash, 'f'.repeat(64)]);
    expect(vpcDelta['raw']).toBeDefined();
    const instanceDelta = diff.changed.find((c) => c.id === '6ypuex6yd2m3vbyu73g3nnxfh5')!.delta as Record<string, unknown>;
    expect(instanceDelta).toEqual({ state: ['running', 'stopped'] });
  });

  it('a delta patches the old comparable projection into the new one', () => {
    const vpc = aws.resources[2]!;
    const changed = { ...vpc, tags: { env: 'staging' }, exposure: 'internal' as const };
    const b = makeSnapshot('d'.repeat(64), aws.resources.map((r) => (r.id === vpc.id ? changed : r)), aws.relationships);
    const [entry] = diffSnapshots(aws, b).changed;
    expect(applyResourceDelta(comparableResource(vpc), entry!.delta)).toEqual(comparableResource(changed));
  });

  it('comparableResource drops provenance and keeps everything else', () => {
    const r = aws.resources[0]!;
    const comparable = comparableResource(r) as Record<string, unknown>;
    expect('provenance' in comparable).toBe(false);
    expect(comparable['id']).toBe(r.id);
    expect(comparable['raw']).toEqual(r.raw);
  });

  it('does not mutate its inputs', () => {
    const k8s = loadSnapshotFixture('k8s-cluster');
    const a = deepClone(aws);
    const b = deepClone(k8s);
    diffSnapshots(aws, k8s);
    expect(aws).toEqual(a);
    expect(k8s).toEqual(b);
  });
});

describe('diffSnapshots properties (fast-check)', () => {
  it('diff(a, a) is empty', () => {
    fc.assert(
      fc.property(arbSnapshot(), (a) => {
        expect(diffSnapshots(a, a)).toEqual({ from: a.id, to: a.id, ...EMPTY });
      }),
      { numRuns: 100 },
    );
  });

  it('diff(a, b) is the inverse of diff(b, a)', () => {
    fc.assert(
      fc.property(arbSnapshotPair(), ([a, b]) => {
        const ab = diffSnapshots(a, b);
        const ba = diffSnapshots(b, a);
        expect(reverseSnapshotDiff(ab)).toEqual(ba);
        expect(reverseSnapshotDiff(ba)).toEqual(ab);
        expect(ab.added).toEqual(ba.removed);
        expect(ab.relAdded).toEqual(ba.relRemoved);
        expect(ab.changed.map((c) => c.id)).toEqual(ba.changed.map((c) => c.id));
      }),
      { numRuns: 100 },
    );
  });

  it('every delta patches a into b and outputs are sorted and duplicate-free', () => {
    fc.assert(
      fc.property(arbSnapshotPair(), ([a, b]) => {
        const diff = diffSnapshots(a, b);
        const byIdA = new Map(a.resources.map((r) => [r.id, r]));
        const byIdB = new Map(b.resources.map((r) => [r.id, r]));
        for (const { id, delta } of diff.changed) {
          expect(applyResourceDelta(comparableResource(byIdA.get(id)!), delta)).toEqual(comparableResource(byIdB.get(id)!));
        }
        for (const list of [diff.added, diff.removed, diff.relAdded, diff.relRemoved, diff.changed.map((c) => c.id)]) {
          expect(list).toEqual([...new Set(list)].sort());
        }
      }),
      { numRuns: 100 },
    );
  });

  it('the mutation generator really exercises every diff category', () => {
    const seen = { added: 0, removed: 0, changed: 0, relAdded: 0, relRemoved: 0 };
    fc.assert(
      fc.property(arbSnapshotPair(), ([a, b]) => {
        const diff = diffSnapshots(a, b);
        for (const key of Object.keys(seen) as Array<keyof typeof seen>) if (diff[key].length > 0) seen[key] += 1;
      }),
      { numRuns: 100 },
    );
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0);
  });
});
