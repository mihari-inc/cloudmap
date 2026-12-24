// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { makeResource } from '../graph/testing.js';
import { E_BLUEPRINT_INVALID, safeValidateBlueprint, validateBlueprint } from './validate.js';
import { MAX_BLUEPRINT_RESOURCES } from './schema.js';
import { bpId, makeBlueprint, makeBox } from './testing.js';

describe('validateBlueprint', () => {
  it('returns the parsed document when it is well formed', () => {
    const doc = makeBlueprint();
    expect(validateBlueprint(doc)).toEqual(doc);
  });

  it('throws a CloudmapError naming the offending path', () => {
    try {
      validateBlueprint({ ...makeBlueprint(), name: 42 });
      expect.unreachable('a malformed document must throw');
    } catch (error) {
      expect(isCloudmapError(error)).toBe(true);
      expect((error as { code: string }).code).toBe(E_BLUEPRINT_INVALID);
      expect((error as Error).message).toMatch(/name/);
    }
  });
});

describe('geometry is TOTAL — every resource has a box', () => {
  it('refuses a resource with no box', () => {
    const doc = makeBlueprint();
    const [first] = doc.resources;
    const geometry = { ...doc.geometry };
    delete geometry[first?.id ?? ''];
    const result = safeValidateBlueprint({ ...doc, geometry });
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues.map((i) => i.message).join(' ')).toMatch(/geometry/i);
  });

  it('refuses a box that belongs to no resource, so nothing is drawn for a ghost', () => {
    const doc = makeBlueprint();
    const result = safeValidateBlueprint({ ...doc, geometry: { ...doc.geometry, [bpId('z')]: makeBox() } });
    expect(result.ok).toBe(false);
  });
});

describe('referential integrity of an authored document', () => {
  it('refuses a duplicate resource id', () => {
    const doc = makeBlueprint();
    const [first] = doc.resources;
    expect(safeValidateBlueprint({ ...doc, resources: [...doc.resources, first] }).ok).toBe(false);
  });

  it('refuses a parentId that is not in the document', () => {
    const doc = makeBlueprint();
    const resources = doc.resources.map((r, i) => (i === 0 ? { ...r, parentId: bpId('z') } : r));
    expect(safeValidateBlueprint({ ...doc, resources }).ok).toBe(false);
  });

  it('refuses an edge whose endpoint is not in the document', () => {
    const doc = makeBlueprint();
    const [edge] = doc.relationships;
    expect(safeValidateBlueprint({ ...doc, relationships: [{ ...edge, to: bpId('z'), key: `${edge?.type}|${edge?.from}|${bpId('z')}` }] }).ok).toBe(false);
  });

  it('refuses two annotations sharing an id', () => {
    const doc = makeBlueprint();
    const note = { kind: 'note', id: 'n1', text: 'one', x: 0, y: 0, w: 10, h: 10 } as const;
    expect(safeValidateBlueprint({ ...doc, annotations: [note, { ...note, text: 'two' }] }).ok).toBe(false);
  });
});

describe('the 2000-resource cap', () => {
  it('is reported as an issue rather than thrown from zod raw', () => {
    const resources = Array.from({ length: MAX_BLUEPRINT_RESOURCES + 1 }, (_, i) =>
      makeResource({ id: String(i).padStart(26, 'a'), provider: 'aws', type: 'AWS::EC2::Instance' }),
    );
    const geometry = Object.fromEntries(resources.map((r) => [r.id, makeBox()]));
    const result = safeValidateBlueprint({ ...makeBlueprint(), resources, geometry });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.issues.map((i) => i.path).join(' ')).toMatch(/resources/);
  });
});
