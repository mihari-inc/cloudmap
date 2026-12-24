// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { makeRelationship, makeResource } from '../graph/testing.js';
import { SEED_KINDS } from './schema.js';
import { boxFromPosition, seedBlueprint } from './seed.js';
import { verifyBlueprintId } from './identity.js';
import { E_BLUEPRINT_INVALID, safeValidateBlueprint } from './validate.js';
import { blueprintRelationships, blueprintResources, bpId } from './testing.js';

const AT = '2026-09-14T08:00:00.000Z';
const source = () => ({ resources: blueprintResources(), relationships: blueprintRelationships() });

describe('seedBlueprint', () => {
  it('makes a blank canvas that is already a valid, stamped document', async () => {
    const doc = await seedBlueprint({ from: 'blank', name: 'Payments rebuild', at: AT });
    expect(doc.schema).toBe('cloudmap.blueprint/v1');
    expect(doc.slug).toBe('payments-rebuild');
    expect(doc.version).toBe(1);
    expect(doc.resources).toEqual([]);
    expect(doc.geometry).toEqual({});
    expect(doc.seededFrom).toEqual({ from: 'blank', at: AT });
    expect(await verifyBlueprintId(doc)).toBe(true);
  });

  it('accepts all five sources and records which one it was', async () => {
    for (const from of SEED_KINDS) {
      const doc = await seedBlueprint({ from, name: 'seeded', at: AT, ...(from === 'blank' ? {} : { source: source() }) });
      expect(doc.seededFrom?.from).toBe(from);
      expect(safeValidateBlueprint(doc).ok).toBe(true);
    }
  });

  it('copies the rows in rather than aliasing the caller arrays', async () => {
    const input = source();
    const doc = await seedBlueprint({ from: 'snapshot', name: 'seeded', at: AT, source: input, ref: 'a'.repeat(64) });
    expect(doc.resources).toEqual(input.resources);
    expect(doc.resources).not.toBe(input.resources);
    expect(doc.seededFrom?.ref).toBe('a'.repeat(64));
  });
});

describe('ELK runs once, at seed time, and geometry is total from then on', () => {
  it('stores the positions a single layout pass produced', async () => {
    const positions = { [bpId('a')]: { x: 5, y: 6, width: 300, height: 200 }, [bpId('b')]: { x: 7, y: 8, width: 90, height: 40 } };
    const doc = await seedBlueprint({ from: 'snapshot', name: 'seeded', at: AT, source: source(), positions });
    expect(doc.geometry[bpId('a')]).toEqual({ x: 5, y: 6, w: 300, h: 200 });
    expect(doc.geometry[bpId('b')]).toEqual({ x: 7, y: 8, w: 90, h: 40 });
  });

  it('falls back to a deterministic grid for anything the pass did not place, so no box is ever missing', async () => {
    const positions = { [bpId('a')]: { x: 5, y: 6, width: 300, height: 200 } };
    const first = await seedBlueprint({ from: 'snapshot', name: 'seeded', at: AT, source: source(), positions });
    const second = await seedBlueprint({ from: 'snapshot', name: 'seeded', at: AT, source: source(), positions });
    expect(Object.keys(first.geometry).sort()).toEqual([bpId('a'), bpId('b')]);
    expect(first.geometry[bpId('b')]).toEqual(second.geometry[bpId('b')]);
    expect(first.id).toBe(second.id);
  });

  it('converts one ELK position into one box', () => {
    expect(boxFromPosition({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });
});

describe('seeding is ONE WAY', () => {
  it('produces a document that carries none of a snapshot envelope', async () => {
    const doc = await seedBlueprint({ from: 'snapshot', name: 'seeded', at: AT, source: source() });
    for (const key of ['takenAt', 'coverage', 'scopes', 'stats', 'kind']) expect(doc).not.toHaveProperty(key);
    expect(doc.schema).not.toBe('cloudmap.snapshot/v1');
  });

  it('refuses to seed past the 2000-resource cap instead of silently truncating', async () => {
    const resources = Array.from({ length: 2_001 }, (_, i) => makeResource({ id: String(i).padStart(26, 'a'), provider: 'aws', type: 'AWS::EC2::Instance' }));
    await expect(seedBlueprint({ from: 'snapshot', name: 'too big', at: AT, source: { resources } })).rejects.toThrow(/E_BLUEPRINT_INVALID|resources/);
  });

  it('drops an edge whose endpoints the seed did not carry, rather than drawing it to nowhere', async () => {
    const dangling = makeRelationship('depends_on', bpId('a'), bpId('z'), 'declared');
    const doc = await seedBlueprint({ from: 'tfstate', name: 'seeded', at: AT, source: { resources: blueprintResources(), relationships: [...blueprintRelationships(), dangling] } });
    expect(doc.relationships.map((r) => r.key)).toEqual(blueprintRelationships().map((r) => r.key));
  });
});

describe('a non-blank provenance must actually carry rows', () => {
  it('refuses every non-blank source with no `source`, rather than stamping a provenance it cannot back', async () => {
    for (const from of SEED_KINDS.filter((k) => k !== 'blank')) {
      let thrown: unknown;
      try {
        await seedBlueprint({ from, name: 'liar', at: AT });
      } catch (error) {
        thrown = error;
      }
      expect(isCloudmapError(thrown), `from: '${from}' was accepted with no source`).toBe(true);
      expect((thrown as { code: string }).code).toBe(E_BLUEPRINT_INVALID);
      expect((thrown as Error).message).toMatch(/source/);
      expect((thrown as Error).message).toContain(from);
    }
  });

  it('still lets `blank` omit the source, because a blank canvas claims no provenance', async () => {
    const doc = await seedBlueprint({ from: 'blank', name: 'nothing yet', at: AT });
    expect(doc.seededFrom).toEqual({ from: 'blank', at: AT });
    expect(doc.resources).toEqual([]);
  });

  it('accepts a source of zero resources: an empty estate is observed, not absent', async () => {
    const doc = await seedBlueprint({ from: 'snapshot', name: 'empty estate', at: AT, source: { resources: [] }, ref: 'b'.repeat(64) });
    expect(doc.resources).toEqual([]);
    expect(doc.geometry).toEqual({});
    expect(doc.seededFrom).toEqual({ from: 'snapshot', ref: 'b'.repeat(64), at: AT });
    expect(safeValidateBlueprint(doc).ok).toBe(true);
    expect(await verifyBlueprintId(doc)).toBe(true);
  });

  it('refuses an absent source even when the caller supplied positions and a ref', async () => {
    await expect(seedBlueprint({ from: 'tf-plan', name: 'liar', at: AT, ref: 'plan.json', positions: { [bpId('a')]: { x: 0, y: 0, width: 1, height: 1 } } })).rejects.toThrow(
      /source/,
    );
  });
});
