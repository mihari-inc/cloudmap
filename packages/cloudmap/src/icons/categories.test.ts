// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { KNOWN_CATEGORIES, KNOWN_KINDS } from '../model/kinds.js';
import { CATEGORY_GLYPH, KIND_GLYPH, glyphForCategory, glyphForKind } from './categories.js';
import { tier1Symbol } from './tier1.js';

describe('category and kind glyph tables', () => {
  it('maps all 13 documented categories to an existing Tier-1 symbol', () => {
    expect(Object.keys(CATEGORY_GLYPH).sort()).toEqual([...KNOWN_CATEGORIES].sort());
    for (const category of KNOWN_CATEGORIES) expect(tier1Symbol(CATEGORY_GLYPH[category]), category).toBeDefined();
  });

  it('maps every documented kind to an existing Tier-1 symbol', () => {
    expect(Object.keys(KIND_GLYPH).sort()).toEqual([...KNOWN_KINDS].sort());
    for (const kind of KNOWN_KINDS) expect(tier1Symbol(KIND_GLYPH[kind]), kind).toBeDefined();
  });

  it('follows the taxonomy table for the headline kinds', () => {
    expect(KIND_GLYPH.network).toBe('cb:virtual-private-cloud');
    expect(KIND_GLYPH.instance).toBe('cb:virtual-machine');
    expect(KIND_GLYPH.database).toBe('cb:data-base');
    expect(KIND_GLYPH.bucket).toBe('cb:object-storage');
    expect(KIND_GLYPH.load_balancer).toBe('cb:load-balancer-vpc');
    expect(KIND_GLYPH.container_cluster).toBe('k8s:control-plane');
    expect(KIND_GLYPH.k8s_pod).toBe('k8s:pod');
    expect(KIND_GLYPH.unknown).toBe('lu:box');
  });

  it('glyphForKind is undefined for undocumented kinds, glyphForCategory always answers', () => {
    expect(glyphForKind('instance')).toBe('cb:virtual-machine');
    expect(glyphForKind('brand-new-kind')).toBeUndefined();
    expect(glyphForCategory('compute')).toBe(CATEGORY_GLYPH.compute);
    expect(glyphForCategory('brand-new-category')).toBe(CATEGORY_GLYPH.unknown);
  });
});
