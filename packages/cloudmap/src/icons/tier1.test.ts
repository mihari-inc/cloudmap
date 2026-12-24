// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { AWS_SYNTHETIC_TYPES, K8S_TYPES } from '../registry/index.js';
import { CARBON_IDS, K8S_ICONS, LUCIDE_SLUGS } from './picks.js';
import { ICON_REF_PATTERN, symbolIdOf } from './symbol.js';
import { PLAIN_TILE, PLAIN_TILE_REF, TIER1_SYMBOLS, tier1Symbol } from './tier1.js';
import { TIER1_GENERATED, TIER1_GENERATOR } from './tier1.generated.js';

const SPDX_OK = new Set(['ISC', 'Apache-2.0', 'MIT']);

describe('Tier-1 generated symbols', () => {
  it('carries a generator stamp with pinned sources', () => {
    expect(TIER1_GENERATOR.script).toMatch(/gen-icons\.mts$/);
    expect(TIER1_GENERATOR.sources.lucide).toMatch(/^\d+\.\d+\.\d+$/);
    expect(TIER1_GENERATOR.sources.carbon).toMatch(/^\d+\.\d+\.\d+$/);
    expect(TIER1_GENERATOR.sources.kubernetes).toMatch(/^[0-9a-f]{40}$/);
  });

  it('every symbol has a licence, a source URL, a viewBox and a body', () => {
    expect(TIER1_GENERATED.length).toBeGreaterThan(100);
    for (const s of TIER1_GENERATED) {
      expect(SPDX_OK.has(s.license), `${s.ref} licence ${s.license}`).toBe(true);
      expect(s.source).toMatch(/^https:\/\//);
      expect(s.viewBox).toMatch(/^-?\d+(\.\d+)? -?\d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)?$/);
      expect(s.body.length).toBeGreaterThan(0);
      expect(s.ref).toMatch(ICON_REF_PATTERN);
      expect(s.id).toBe(symbolIdOf(s.ref));
    }
  });

  it('cherry-picked ~60 Lucide (ISC) and ~40 Carbon (Apache-2.0) glyphs', () => {
    const lucide = TIER1_GENERATED.filter((s) => s.set === 'lucide');
    const carbon = TIER1_GENERATED.filter((s) => s.set === 'carbon');
    expect(lucide.length).toBeGreaterThanOrEqual(55);
    expect(lucide.length).toBeLessThanOrEqual(80);
    expect(carbon.length).toBeGreaterThanOrEqual(35);
    expect(carbon.length).toBeLessThanOrEqual(60);
    expect(new Set(lucide.map((s) => s.license))).toEqual(new Set(['ISC']));
    expect(new Set(carbon.map((s) => s.license))).toEqual(new Set(['Apache-2.0']));
    expect(lucide.map((s) => s.ref).sort()).toEqual([...LUCIDE_SLUGS].map((n) => `lu:${n}`).sort());
    expect(carbon.map((s) => s.ref).sort()).toEqual([...CARBON_IDS].map((n) => `cb:${n}`).sort());
  });

  it('vendors the Kubernetes community icons (Apache-2.0) with clean bodies', () => {
    const k8s = TIER1_GENERATED.filter((s) => s.set === 'kubernetes');
    expect(k8s.length).toBe(K8S_ICONS.length);
    expect(k8s.length).toBeGreaterThanOrEqual(30);
    for (const s of k8s) {
      expect(s.license).toBe('Apache-2.0');
      expect(s.source).toContain('github.com/kubernetes/community');
      expect(s.body).not.toMatch(/inkscape|sodipodi|<metadata|<\?xml|<!--|\bid=|<a[\s>]|font-|style=/);
      expect(s.body).not.toMatch(/\d\.\d{5}/);
    }
  });

  it('symbol ids and refs are unique', () => {
    expect(new Set(TIER1_SYMBOLS.map((s) => s.id)).size).toBe(TIER1_SYMBOLS.length);
    expect(new Set(TIER1_SYMBOLS.map((s) => s.ref)).size).toBe(TIER1_SYMBOLS.length);
  });

  it('bodies contain no scripts, event handlers or external references', () => {
    for (const s of TIER1_SYMBOLS) {
      expect(s.body).not.toMatch(/<script|javascript:|\son[a-z]+=|href=|<foreignObject|<image/i);
    }
  });

  it('ships the cloudmap-drawn plain tile', () => {
    expect(PLAIN_TILE.ref).toBe(PLAIN_TILE_REF);
    expect(PLAIN_TILE.license).toBe('MIT');
    expect(tier1Symbol(PLAIN_TILE_REF)).toBe(PLAIN_TILE);
    expect(TIER1_SYMBOLS).toContain(PLAIN_TILE);
    expect(Object.isFrozen(TIER1_SYMBOLS)).toBe(true);
  });

  it('every icon id referenced by the type registry exists', () => {
    const refs = [...K8S_TYPES, ...AWS_SYNTHETIC_TYPES].flatMap((e) => (e.icon === undefined ? [] : [e.icon]));
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(tier1Symbol(ref), ref).toBeDefined();
    expect(tier1Symbol('lu:does-not-exist')).toBeUndefined();
  });
});
