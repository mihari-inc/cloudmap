// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CLOUDMAP_SOURCE } from '../tier1.js';
import { assertValidSymbol, symbolIdOf } from '../symbol.js';
import { isoIconPlacement } from './policy.js';
import { ISO_TILE_REFS, ISO_TILE_SYMBOLS, buildIsoSymbolDefs, isoTileRef, isoTileSymbol } from './tiles.js';

describe('isometric tiles', () => {
  it('ships cloudmap-drawn artwork under the package licence, with a source and a set', () => {
    expect(ISO_TILE_SYMBOLS.length).toBeGreaterThan(3);
    for (const symbol of ISO_TILE_SYMBOLS) {
      expect(() => assertValidSymbol(symbol)).not.toThrow();
      expect(symbol.license).toBe('MIT');
      expect(symbol.source).toBe(CLOUDMAP_SOURCE);
      expect(symbol.set).toBe('cloudmap');
      expect(symbol.ref.startsWith('iso:')).toBe(true);
      expect(symbol.id).toBe(symbolIdOf(symbol.ref));
    }
  });

  it('carries no vendor artwork: geometry only, no embedded or linked image', () => {
    for (const symbol of ISO_TILE_SYMBOLS) {
      expect(symbol.body).not.toContain('<image');
      expect(symbol.body).not.toContain('base64');
      expect(symbol.body).not.toContain('href');
      expect(symbol.body).not.toContain('xlink');
    }
  });

  it('is drawn in currentColor so a host theme paints it', () => {
    for (const symbol of ISO_TILE_SYMBOLS) expect(symbol.body).toContain('currentColor');
  });

  it('is projectable by the placement policy - which is the whole point of drawing it here', () => {
    for (const ref of ISO_TILE_REFS) expect(isoIconPlacement(ref)).toBe('projected');
  });

  it('picks a tile by what a kind IS, and always answers something', () => {
    expect(isoTileRef('database')).toBe('iso:drum');
    expect(isoTileRef('bucket')).toBe('iso:drum');
    expect(isoTileRef('instance')).toBe('iso:cube');
    expect(isoTileRef('network')).toBe('iso:slab');
    expect(isoTileRef('quantum_thing')).toBe('iso:cube');
  });

  it('resolves a ref to its symbol and an unknown ref to nothing', () => {
    expect(isoTileSymbol('iso:cube')?.ref).toBe('iso:cube');
    expect(isoTileSymbol('lu:box')).toBeUndefined();
  });

  it('inlines only the symbols a document asked for, deduplicated and in id order', () => {
    const defs = buildIsoSymbolDefs(['iso:drum', 'iso:cube', 'iso:cube', 'lu:box']);
    expect(defs.indexOf('id="ic-iso-cube"')).toBeLessThan(defs.indexOf('id="ic-iso-drum"'));
    expect([...defs.matchAll(/<symbol /g)]).toHaveLength(2);
    expect(defs).not.toContain('lu-box');
    expect(buildIsoSymbolDefs([])).toBe('');
  });
});
