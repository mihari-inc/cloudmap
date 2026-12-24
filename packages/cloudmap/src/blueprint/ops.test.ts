// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { makeResource } from '../graph/testing.js';
import type { Resource } from '../model/resource.js';
import { relationshipKey } from '../model/relationship.js';
import {
  BLUEPRINT_OPS,
  E_BLUEPRINT_OP,
  addAnnotation,
  addEdge,
  addNode,
  editAnnotation,
  moveNode,
  removeAnnotation,
  removeEdge,
  removeNode,
  renameNode,
  reparentNode,
  resizeNode,
} from './ops.js';
import type { Annotation, Blueprint } from './schema.js';
import { safeValidateBlueprint } from './validate.js';
import { bpId, makeBlueprint, makeBox } from './testing.js';

const VPC = bpId('a');
const WEB = bpId('b');
const CACHE = bpId('c');
const SUBNET = bpId('d');
const REGION = bpId('e');
const ZONE = bpId('f');
const OTHER = bpId('g');
const FOLDER_A = bpId('h');
const FOLDER_B = bpId('i');

const cache = () => makeResource({ id: CACHE, provider: 'aws', type: 'AWS::ElastiCache::CacheCluster', kind: 'cache', name: 'planned-cache' });

/** Runs `op` and asserts the document it was given came out unchanged. */
const pure = <T>(doc: T, op: (doc: T) => unknown): unknown => {
  const before = structuredClone(doc);
  const after = op(doc);
  expect(doc).toEqual(before);
  return after;
};

describe('the eleven ops', () => {
  it('are exactly the documented set', () => {
    expect([...BLUEPRINT_OPS]).toEqual([
      'addNode',
      'removeNode',
      'renameNode',
      'moveNode',
      'resizeNode',
      'reparentNode',
      'addEdge',
      'removeEdge',
      'addAnnotation',
      'editAnnotation',
      'removeAnnotation',
    ]);
    expect(BLUEPRINT_OPS).toHaveLength(11);
  });

  it('every one of them returns a new document with the next version, and mutates nothing', () => {
    const doc = makeBlueprint();
    const note: Annotation = { kind: 'note', id: 'n1', text: 'why', x: 0, y: 0, w: 10, h: 10 };
    const withNote = makeBlueprint({ annotations: [note] });
    const results = [
      pure(doc, (d) => addNode(d, cache(), makeBox({ x: 400 }))),
      pure(doc, (d) => removeNode(d, WEB)),
      pure(doc, (d) => renameNode(d, WEB, 'payments-api')),
      pure(doc, (d) => moveNode(d, WEB, { x: 10, y: 20 })),
      pure(doc, (d) => resizeNode(d, WEB, { w: 50, h: 40 })),
      pure(doc, (d) => reparentNode(d, WEB, null)),
      pure(doc, (d) => addEdge(d, { type: 'depends_on', from: WEB, to: VPC })),
      pure(doc, (d) => removeEdge(d, relationshipKey('routes_to', VPC, WEB))),
      pure(doc, (d) => addAnnotation(d, note)),
      pure(withNote, (d) => editAnnotation(d, 'n1', { text: 'because' })),
      pure(withNote, (d) => removeAnnotation(d, 'n1')),
    ];
    for (const result of results) expect((result as { version: number }).version).toBe(2);
    for (const result of results) expect(safeValidateBlueprint(result).ok).toBe(true);
  });
});

describe('node ops', () => {
  it('addNode stores the resource and its box together, so geometry stays total', () => {
    const doc = addNode(makeBlueprint(), cache(), makeBox({ x: 400 }));
    expect(doc.resources.map((r) => r.id)).toEqual([VPC, WEB, CACHE]);
    expect(doc.geometry[CACHE]).toEqual(makeBox({ x: 400 }));
  });

  it('addNode refuses an id already on the canvas', () => {
    expect(() => addNode(makeBlueprint(), makeResource({ id: WEB, provider: 'aws', type: 'AWS::EC2::Instance' }), makeBox())).toThrow(/already/i);
  });

  it('removeNode drops the box and every edge that touched the node', () => {
    const doc = removeNode(makeBlueprint(), WEB);
    expect(doc.resources.map((r) => r.id)).toEqual([VPC]);
    expect(doc.geometry[WEB]).toBeUndefined();
    expect(doc.relationships).toEqual([]);
  });

  it('removeNode adopts the children of what it removes rather than orphaning them', () => {
    const doc = removeNode(makeBlueprint(), VPC);
    expect(doc.resources.map((r) => [r.id, r.parentId])).toEqual([[WEB, null]]);
  });

  it('renameNode changes the name and nothing else', () => {
    const doc = renameNode(makeBlueprint(), WEB, 'payments-api');
    expect(doc.resources.find((r) => r.id === WEB)?.name).toBe('payments-api');
    expect(doc.geometry).toEqual(makeBlueprint().geometry);
  });

  it('moveNode keeps the size and resizeNode keeps the position', () => {
    const moved = moveNode(makeBlueprint(), WEB, { x: 10, y: 20 });
    expect(moved.geometry[WEB]).toEqual({ x: 10, y: 20, w: 160, h: 80 });
    const resized = resizeNode(makeBlueprint(), WEB, { w: 50, h: 40 });
    expect(resized.geometry[WEB]).toEqual({ x: 200, y: 0, w: 50, h: 40 });
  });

  it('resizeNode refuses a degenerate box', () => {
    expect(() => resizeNode(makeBlueprint(), WEB, { w: 0, h: 40 })).toThrow(/positive/i);
  });

  it('reparentNode accepts a new parent and null', () => {
    expect(reparentNode(makeBlueprint(), WEB, null).resources.find((r) => r.id === WEB)?.parentId).toBeNull();
    const doc = addNode(makeBlueprint(), cache(), makeBox());
    expect(reparentNode(doc, CACHE, VPC).resources.find((r) => r.id === CACHE)?.parentId).toBe(VPC);
  });

  it('reparentNode refuses a cycle, because parentId is a tree', () => {
    try {
      reparentNode(makeBlueprint(), VPC, WEB);
      expect.unreachable('a cycle must be refused');
    } catch (error) {
      expect(isCloudmapError(error)).toBe(true);
      expect((error as { code: string }).code).toBe(E_BLUEPRINT_OP);
    }
    expect(() => reparentNode(makeBlueprint(), WEB, WEB)).toThrow(/cycle|itself/i);
  });

  it('every node op refuses an id that is not on the canvas', () => {
    const doc = makeBlueprint();
    for (const op of [
      () => removeNode(doc, CACHE),
      () => renameNode(doc, CACHE, 'x'),
      () => moveNode(doc, CACHE, { x: 0, y: 0 }),
      () => resizeNode(doc, CACHE, { w: 1, h: 1 }),
      () => reparentNode(doc, CACHE, null),
    ]) {
      expect(op).toThrow(/not on this canvas/i);
    }
  });
});

/**
 * Containment legality is a rule OF THE DOCUMENT, not of the drag handler that happens
 * to be the first caller (BUILDER.md, "Constraints that do not move"). These tests pin
 * both halves of that: the op refuses, and validation of a document that already holds
 * an illegal nest still passes.
 */
describe('reparentNode enforces the containment chain', () => {
  const subnet = () => makeResource({ id: SUBNET, provider: 'aws', type: 'AWS::EC2::Subnet', kind: 'subnet', name: 'planned-subnet' });
  const region = () => makeResource({ id: REGION, provider: 'aws', type: 'cm::Region', kind: 'region', name: 'eu-west-1' });
  const zone = () => makeResource({ id: ZONE, provider: 'aws', type: 'cm::AvailabilityZone', kind: 'availability_zone', name: 'eu-west-1a' });

  /** A document holding the default VPC + instance plus the extra nodes given, each with a box. */
  const canvas = (...extra: readonly Resource[]): Blueprint => extra.reduce((doc, r) => addNode(doc, r, makeBox({ x: 400 })), makeBlueprint());

  it('accepts a nest the chain allows: zone in region, network in zone, leaf in anything', () => {
    const doc = canvas(region(), zone(), subnet());
    expect(reparentNode(doc, ZONE, REGION).resources.find((r) => r.id === ZONE)?.parentId).toBe(REGION);
    expect(reparentNode(doc, VPC, ZONE).resources.find((r) => r.id === VPC)?.parentId).toBe(ZONE);
    expect(reparentNode(doc, SUBNET, VPC).resources.find((r) => r.id === SUBNET)?.parentId).toBe(VPC);
    expect(reparentNode(doc, WEB, SUBNET).resources.find((r) => r.id === WEB)?.parentId).toBe(SUBNET);
  });

  it('refuses a deeper parent, naming both kinds and the chain', () => {
    const doc = canvas(region(), zone(), subnet());
    try {
      reparentNode(doc, REGION, SUBNET);
      expect.unreachable('a region does not go in a subnet');
    } catch (error) {
      expect(isCloudmapError(error)).toBe(true);
      expect((error as { code: string }).code).toBe(E_BLUEPRINT_OP);
      expect((error as Error).message).toMatch(/subnet/);
      expect((error as Error).message).toMatch(/region/);
      expect((error as Error).message).toMatch(/aws/);
    }
  });

  it('refuses a same-level nest unless the level is nestable', () => {
    const other = makeResource({ id: OTHER, provider: 'aws', type: 'AWS::EC2::VPC', kind: 'network', name: 'planned-vpc-2' });
    expect(() => reparentNode(canvas(other), OTHER, VPC)).toThrow(/network/);
    const f1 = makeResource({ id: FOLDER_A, provider: 'aws', type: 'AWS::Organizations::OrganizationalUnit', kind: 'folder', name: 'platform' });
    const f2 = makeResource({ id: FOLDER_B, provider: 'aws', type: 'AWS::Organizations::OrganizationalUnit', kind: 'folder', name: 'payments' });
    expect(reparentNode(canvas(f1, f2), FOLDER_B, FOLDER_A).resources.find((r) => r.id === FOLDER_B)?.parentId).toBe(FOLDER_A);
  });

  it('refuses a leaf as a parent: an instance holds nothing', () => {
    const doc = canvas(subnet(), region());
    expect(() => reparentNode(doc, SUBNET, WEB)).toThrow(/instance/);
    expect(() => reparentNode(doc, REGION, WEB)).toThrow(/instance/);
  });

  it('reads the provider off the child scope, and stays inert for a provider with no chain', () => {
    const tf = (id: string, kind: string): Resource =>
      makeResource({ id, provider: 'terraform', type: `terraform:${kind}`, kind, scope: { provider: 'terraform', account: 'root' } });
    const doc = canvas(tf(REGION, 'instance'), tf(ZONE, 'network'));
    expect(reparentNode(doc, ZONE, REGION).resources.find((r) => r.id === ZONE)?.parentId).toBe(REGION);
  });

  it('still refuses a cycle and an unknown id before it ever looks at kinds', () => {
    expect(() => reparentNode(makeBlueprint(), VPC, WEB)).toThrow(/cycle/i);
    expect(() => reparentNode(makeBlueprint(), CACHE, VPC)).toThrow(/not on this canvas/i);
  });

  it('never rejects a document that already holds an illegal nest: validation is unchanged', () => {
    const illegal = makeBlueprint({
      resources: [
        makeResource({ id: VPC, provider: 'aws', type: 'AWS::EC2::VPC', kind: 'network', name: 'planned-vpc', parentId: WEB }),
        makeResource({ id: WEB, provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', name: 'planned-web' }),
      ],
      relationships: [],
    });
    const validated = safeValidateBlueprint(illegal);
    expect(validated.ok).toBe(true);
    // And it stays editable: every op but a fresh illegal reparent still works on it.
    expect(renameNode(illegal, VPC, 'renamed').resources[0]?.name).toBe('renamed');
    expect(reparentNode(illegal, VPC, null).resources[0]?.parentId).toBeNull();
  });
});

describe('edge ops', () => {
  it('addEdge builds the key the model prescribes and marks the edge declared', () => {
    const doc = addEdge(makeBlueprint(), { type: 'depends_on', from: WEB, to: VPC });
    const added = doc.relationships.find((r) => r.type === 'depends_on');
    expect(added?.key).toBe(relationshipKey('depends_on', WEB, VPC));
    expect(added?.confidence).toBe('declared');
    expect(added?.source).toBe('manual');
  });

  it('addEdge refuses an endpoint that is not on the canvas, and a duplicate key', () => {
    expect(() => addEdge(makeBlueprint(), { type: 'depends_on', from: WEB, to: CACHE })).toThrow(/not on this canvas/i);
    expect(() => addEdge(makeBlueprint(), { type: 'routes_to', from: VPC, to: WEB })).toThrow(/already/i);
  });

  it('removeEdge drops exactly one edge and refuses an unknown key', () => {
    expect(removeEdge(makeBlueprint(), relationshipKey('routes_to', VPC, WEB)).relationships).toEqual([]);
    expect(() => removeEdge(makeBlueprint(), 'nope|x|y')).toThrow(/no edge/i);
  });
});

describe('annotation ops', () => {
  const note: Annotation = { kind: 'note', id: 'n1', text: 'why this exists', x: 0, y: 0, w: 120, h: 60 };

  it('addAnnotation appends and refuses a duplicate id', () => {
    const doc = addAnnotation(makeBlueprint(), note);
    expect(doc.annotations).toEqual([note]);
    expect(() => addAnnotation(doc, { ...note, text: 'other' })).toThrow(/already/i);
  });

  it('editAnnotation replaces fields in place and refuses to change the kind', () => {
    const doc = addAnnotation(makeBlueprint(), note);
    expect(editAnnotation(doc, 'n1', { text: 'because' }).annotations[0]).toEqual({ ...note, text: 'because' });
    expect(() => editAnnotation(doc, 'n1', { kind: 'frame', label: 'phase 2' } as never)).toThrow(/kind/i);
  });

  it('removeAnnotation drops it and refuses an unknown id', () => {
    const doc = addAnnotation(makeBlueprint(), note);
    expect(removeAnnotation(doc, 'n1').annotations).toEqual([]);
    expect(() => removeAnnotation(doc, 'n2')).toThrow(/no annotation/i);
  });

  it('keeps annotations out of the graph: an annotation never becomes a resource or an edge', () => {
    const doc = addAnnotation(makeBlueprint(), note);
    expect(doc.resources).toHaveLength(2);
    expect(doc.relationships).toHaveLength(1);
  });
});
