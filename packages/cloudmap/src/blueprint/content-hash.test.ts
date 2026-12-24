// SPDX-License-Identifier: MIT
/**
 * ADR-5 survives anything anyone draws.
 *
 * `contentHash(snapshot)` is the projection `../model/ids.ts` hashes to decide whether a
 * push is new: sorted resources reduced to `{ id, rawHash, parentId, tags, state,
 * exposure, network, size, costHints }` and sorted relationships reduced to
 * `{ key, confidence, attrs }`. It deliberately carries NO provenance, NO timestamps and
 * NO geometry, which is what makes "an identical push bumps `lastSeenAt` and never
 * inserts" true.
 *
 * A drawing must not be able to break that. If composing a manual layer or authoring a
 * blueprint could shift the hash by one bit, the next agent push of an UNCHANGED estate
 * would look like a new estate and insert a duplicate row. These tests prove it cannot:
 * the hash is byte-identical before and after, because neither feature touches the
 * snapshot at all.
 */
import { describe, expect, it } from 'vitest';

import { makeRelationship, makeResource, makeSnapshot } from '../graph/testing.js';
import { contentHash } from '../model/ids.js';
import { compose } from '../manual/compose.js';
import { mintOp } from '../manual/ops.js';
import type { ManualOpLog } from '../manual/schema.js';
import { addAnnotation, addEdge, addNode, editAnnotation, moveNode, removeAnnotation, removeEdge, removeNode, renameNode, reparentNode, resizeNode } from './ops.js';
import { seedBlueprint } from './seed.js';
import type { Annotation } from './schema.js';
import { bpId, makeBox } from './testing.js';

const VPC = bpId('a');
const WEB = bpId('b');
const DRAWN = bpId('c');
const CACHE = bpId('d');

const estate = () => ({
  resources: [
    makeResource({ id: VPC, provider: 'aws', type: 'AWS::EC2::VPC', kind: 'network', name: 'prod-vpc', tags: { env: 'prod' } }),
    makeResource({ id: WEB, provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', name: 'web-1', parentId: VPC, state: 'running' }),
  ],
  relationships: [makeRelationship('routes_to', VPC, WEB)],
});

const snapshotOf = () => {
  const { resources, relationships } = estate();
  return makeSnapshot('f'.repeat(64), resources, relationships);
};

let counter = 0;
const op = (payload: Parameters<typeof mintOp>[0]) => {
  counter += 1;
  return mintOp(payload, { actor: 'ana', now: 1_767_225_600_000 + counter, opId: `op-${counter}`, versionNonce: counter });
};

describe('contentHash is invariant under a manual layer', () => {
  it('is byte-identical after composing a log that renames, reparents, hides, pins, notes and draws', async () => {
    const snapshot = snapshotOf();
    const before = await contentHash(snapshot);
    const untouched = structuredClone(snapshot);

    const log: ManualOpLog = [
      op({ op: 'node.rename', field: 'label', nodeId: WEB, label: 'payments-api' }),
      op({ op: 'node.reparent', field: 'parentId', nodeId: WEB, parentId: null }),
      op({ op: 'node.hide', field: 'hidden', nodeId: VPC, hidden: true }),
      op({ op: 'pin.set', field: 'pin', nodeId: WEB, pin: { x: 10, y: 20 } }),
      op({ op: 'note.add', field: 'note', nodeId: WEB, noteId: 'n1', body: 'owned by payments' }),
      op({ op: 'cost.assume', field: 'costAssumption', nodeId: WEB, costAssumption: { monthlyEstimate: 90, currency: 'EUR' } }),
      op({ op: 'node.add', field: 'label', nodeId: DRAWN, label: 'planned cache', kind: 'cache' }),
      op({ op: 'edge.add', relType: 'manual:depends_on', from: WEB, to: DRAWN }),
    ];
    const view = compose(snapshot.resources, snapshot.relationships, log);

    expect(view.nodes.map((n) => n.id)).toContain(DRAWN);
    expect(snapshot.resources.map((r) => r.id)).not.toContain(DRAWN);
    expect(await contentHash(snapshot)).toBe(before);
    expect(snapshot).toEqual(untouched);
  });
});

describe('contentHash is invariant under authoring a blueprint', () => {
  it('is byte-identical after seeding from the snapshot and running all eleven ops', async () => {
    const snapshot = snapshotOf();
    const before = await contentHash(snapshot);
    const untouched = structuredClone(snapshot);
    const note: Annotation = { kind: 'note', id: 'n1', text: 'phase 2', x: 0, y: 0, w: 120, h: 60 };

    const seeded = await seedBlueprint({ from: 'snapshot', name: 'Payments rebuild', at: '2026-09-14T08:00:00.000Z', source: snapshot, ref: snapshot.id });
    const cache = makeResource({ id: CACHE, provider: 'aws', type: 'AWS::ElastiCache::CacheCluster', kind: 'cache', name: 'planned-cache' });
    const authored = removeAnnotation(
      editAnnotation(
        addAnnotation(
          removeEdge(
            addEdge(
              reparentNode(
                resizeNode(moveNode(renameNode(removeNode(addNode(seeded, cache, makeBox({ x: 400 })), WEB), CACHE, 'cache-1'), CACHE, { x: 5, y: 5 }), CACHE, { w: 200, h: 120 }),
                CACHE,
                VPC,
              ),
              { type: 'depends_on', from: CACHE, to: VPC },
            ),
            'depends_on|' + CACHE + '|' + VPC,
          ),
          note,
        ),
        'n1',
        { text: 'phase 3' },
      ),
      'n1',
    );

    expect(authored.version).toBe(12);
    expect(authored.resources.map((r) => r.id)).toEqual([VPC, CACHE]);
    expect(await contentHash(snapshot)).toBe(before);
    expect(snapshot).toEqual(untouched);
  });

  it('carries no geometry: moving and resizing boxes leaves the content projection alone', async () => {
    const seeded = await seedBlueprint({ from: 'blank', name: 'grid', at: '2026-09-14T08:00:00.000Z' });
    const resource = makeResource({ id: CACHE, provider: 'aws', type: 'AWS::ElastiCache::CacheCluster', kind: 'cache' });
    const placed = addNode(seeded, resource, makeBox());
    const moved = resizeNode(moveNode(placed, CACHE, { x: 999, y: 999 }), CACHE, { w: 12, h: 12 });
    expect(await contentHash(moved)).toBe(await contentHash(placed));
    expect(moved.geometry[CACHE]).not.toEqual(placed.geometry[CACHE]);
  });
});

describe('the ADR-5 rule the invariance protects', () => {
  it('an identical push hashes identically even though every timestamp moved', async () => {
    const first = snapshotOf();
    const second = {
      ...first,
      takenAt: '2026-09-14T09:00:00.000Z',
      resources: first.resources.map((r) => ({ ...r, provenance: { ...r.provenance, observedAt: '2026-09-14T09:00:00.000Z', lastSeenAt: '2026-09-14T09:00:00.000Z' } })),
    };
    expect(await contentHash(second)).toBe(await contentHash(first));
  });
});
