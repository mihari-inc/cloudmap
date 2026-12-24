// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { SHA256_HEX_PATTERN, canonicalJson, sha256Hex } from '../model/ids.js';
import { blueprintId, stampBlueprintId, verifyBlueprintId } from './identity.js';
import { makeBlueprint } from './testing.js';

describe('blueprintId', () => {
  it('is sha256Hex(canonicalJson(doc)) through the engine helpers, with the id itself left out', async () => {
    const doc = await stampBlueprintId(makeBlueprint());
    const { id: _self, ...content } = doc;
    expect(doc.id).toBe(await sha256Hex(canonicalJson(content)));
    expect(doc.id).toMatch(SHA256_HEX_PATTERN);
  });

  it('ignores key order, so a re-serialised document keeps its identity', async () => {
    const doc = makeBlueprint();
    const reordered = Object.fromEntries(Object.entries(doc).reverse()) as typeof doc;
    expect(await blueprintId(reordered)).toBe(await blueprintId(doc));
  });

  it('changes when a single box moves by one pixel — geometry IS the design', async () => {
    const doc = await stampBlueprintId(makeBlueprint());
    const first = doc.resources[0]?.id ?? '';
    const box = doc.geometry[first];
    const moved = { ...doc, geometry: { ...doc.geometry, [first]: { ...box, x: (box?.x ?? 0) + 1 } } } as typeof doc;
    expect(await blueprintId(moved)).not.toBe(doc.id);
  });

  it('verifies a stamped document and refuses a stale one', async () => {
    const doc = await stampBlueprintId(makeBlueprint());
    expect(await verifyBlueprintId(doc)).toBe(true);
    expect(await verifyBlueprintId({ ...doc, name: 'renamed but not restamped' })).toBe(false);
  });
});
