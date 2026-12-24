// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { defaultIconProvider, registerVendorIcons } from './provider.js';
import { buildSprite, buildSymbol, buildSymbolDefs } from './sprite.js';
import { TIER1_SYMBOLS } from './tier1.js';

const symbolIds = (svg: string): string[] => [...svg.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1] ?? '');

describe('buildSprite', () => {
  it('returns one <svg> sheet with every Tier-1 symbol and unique ids', () => {
    const svg = buildSprite();
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect((svg.match(/<svg\b/g) ?? []).length).toBe(1);
    const ids = symbolIds(svg);
    expect(ids.length).toBe(TIER1_SYMBOLS.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort());
  });

  it('is deterministic', () => {
    expect(buildSprite()).toBe(buildSprite());
  });

  it('restricts to the requested refs, deduplicates and falls back to the tile for unknown refs', () => {
    const svg = buildSprite({ refs: ['k8s:pod', 'lu:box', 'k8s:pod', 'nope:missing'] });
    expect(symbolIds(svg)).toEqual(['ic-cm-tile', 'ic-k8s-pod', 'ic-lu-box']);
  });

  it('includes registered vendor symbols', () => {
    const provider = registerVendorIcons(defaultIconProvider, {
      name: 'acme',
      license: 'NOASSERTION',
      source: 'https://example.invalid',
      symbols: [
        { ref: 'acme:x', id: 'ic-acme-x', viewBox: '0 0 1 1', body: '<path d="M0 0h1"/>', license: 'NOASSERTION', source: 'https://example.invalid', set: 'acme' },
      ],
      resolve: () => undefined,
    });
    expect(buildSprite({ provider, refs: ['acme:x'] })).toContain('<symbol id="ic-acme-x" viewBox="0 0 1 1"><path d="M0 0h1"/></symbol>');
  });

  it('buildSymbolDefs emits only the <symbol> elements for a <defs> block', () => {
    const defs = buildSymbolDefs(['lu:box', 'k8s:svc']);
    expect(defs).not.toContain('<svg');
    expect(symbolIds(defs)).toEqual(['ic-k8s-svc', 'ic-lu-box']);
    expect(buildSymbolDefs([])).toBe('');
  });

  it('buildSymbol escapes the attribute values', () => {
    const out = buildSymbol({ ref: 'x:y', id: 'ic-x-y', viewBox: '0 0 1 1', body: '<path d="M0 0"/>', license: 'X', source: 's', set: 'x' });
    expect(out).toBe('<symbol id="ic-x-y" viewBox="0 0 1 1"><path d="M0 0"/></symbol>');
  });
});
