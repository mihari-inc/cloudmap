// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { KNOWN_CATEGORIES, KNOWN_KINDS } from '../model/kinds.js';
import { PROVIDER_IDS } from '../model/resource.js';
import { KIND_GLYPH } from './categories.js';
import { createIconProvider, defaultIconProvider, registerVendorIcons, resolveIcon } from './provider.js';
import type { IconSubject, VendorIconSet } from './provider.js';
import { PLAIN_TILE_REF } from './tier1.js';
import type { IconSymbol } from './symbol.js';

const vendorSymbol: IconSymbol = Object.freeze({
  ref: 'acme:widget',
  id: 'ic-acme-widget',
  viewBox: '0 0 10 10',
  body: '<circle cx="5" cy="5" r="4" fill="currentColor"/>',
  license: 'NOASSERTION',
  source: 'https://example.invalid/acme-icons',
  set: 'acme',
});

const acme: VendorIconSet = Object.freeze({
  name: 'acme',
  license: 'NOASSERTION',
  source: 'https://example.invalid/acme-icons',
  symbols: [vendorSymbol],
  resolve: (subject: IconSubject) => (subject.type === 'ACME::Widget' ? 'acme:widget' : undefined),
});

describe('resolveIcon chain', () => {
  it('never returns undefined for arbitrary provider / type / kind / category', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), fc.string(), (provider, type, kind, category) => {
        const icon = resolveIcon({ provider, type, kind, category });
        expect(icon).toBeDefined();
        expect(icon.ref).toMatch(/^[a-z][a-z0-9]*:[a-z0-9][a-z0-9-]*$/);
        expect(icon.symbol.body.length).toBeGreaterThan(0);
        expect(icon.symbolId).toBe(icon.symbol.id);
      }),
      { numRuns: 300 },
    );
  });

  it('accepts a bare / empty subject and falls back to the plain tile', () => {
    expect(resolveIcon({}).ref).toBe(PLAIN_TILE_REF);
    expect(resolveIcon({}).tier).toBe('tile');
    expect(resolveIcon({ kind: 'not-a-kind', category: 'nope' }).ref).toBe(PLAIN_TILE_REF);
    expect(resolveIcon({ kind: 'not-a-kind' }).ref).toBe(PLAIN_TILE_REF);
    expect(resolveIcon({ kind: 'unknown' }).ref).toBe('lu:box');
  });

  it('resolves every documented kind to a Tier-1 glyph', () => {
    for (const kind of KNOWN_KINDS) {
      const icon = resolveIcon({ kind });
      expect(icon.tier).toBe('tier1');
      expect(icon.ref).toBe(KIND_GLYPH[kind]);
    }
  });

  it('falls back to the category glyph for an unknown kind with a known category', () => {
    for (const category of KNOWN_CATEGORIES) {
      const icon = resolveIcon({ kind: 'something-new', category });
      expect(icon.tier).toBe('tier1');
      expect(icon.via).toBe('category');
    }
  });

  it('uses the registry row icon when provider and type are known', () => {
    const pod = resolveIcon({ provider: 'kubernetes', type: 'v1/Pod' });
    expect(pod.ref).toBe('k8s:pod');
    expect(pod.via).toBe('registry');
    const vpc = resolveIcon({ provider: 'aws', type: 'AWS::EC2::VPC', kind: 'network' });
    expect(vpc.ref).toBe('cb:virtual-private-cloud');
  });

  it('derives kind and category from the registry when the subject omits them', () => {
    const unknownAws = resolveIcon({ provider: 'aws', type: 'AWS::EC2::SomethingNew' });
    expect(unknownAws.tier).toBe('tier1');
    for (const provider of PROVIDER_IDS) {
      expect(resolveIcon({ provider, type: 'x' }).symbol).toBeDefined();
    }
  });

  it('prefers a vendor set, in registration order, over Tier-1 glyphs', () => {
    const withAcme = registerVendorIcons(defaultIconProvider, acme);
    const hit = withAcme.resolve({ type: 'ACME::Widget', kind: 'instance' });
    expect(hit.tier).toBe('vendor');
    expect(hit.ref).toBe('acme:widget');
    expect(hit.symbol).toBe(vendorSymbol);
    const miss = withAcme.resolve({ type: 'ACME::Other', kind: 'instance' });
    expect(miss.tier).toBe('tier1');
  });

  it('registerVendorIcons returns a new provider and leaves the input untouched', () => {
    const before = defaultIconProvider.vendors.length;
    const next = registerVendorIcons(defaultIconProvider, acme);
    expect(next).not.toBe(defaultIconProvider);
    expect(defaultIconProvider.vendors.length).toBe(before);
    expect(next.vendors.map((v) => v.name)).toEqual(['acme']);
    expect(Object.isFrozen(next)).toBe(true);
    expect(defaultIconProvider.symbol('acme:widget')).toBeUndefined();
    expect(next.symbol('acme:widget')).toBe(vendorSymbol);
  });

  it('resolveRef never returns undefined and falls back to the tile for unknown refs', () => {
    expect(defaultIconProvider.resolveRef('k8s:pod').ref).toBe('k8s:pod');
    expect(defaultIconProvider.resolveRef('aws:ec2').ref).toBe(PLAIN_TILE_REF);
    expect(defaultIconProvider.resolveRef('').ref).toBe(PLAIN_TILE_REF);
  });

  it('rejects vendor sets whose symbols are malformed or unsafe', () => {
    const bad = (patch: Partial<IconSymbol>): VendorIconSet => ({ ...acme, symbols: [{ ...vendorSymbol, ...patch }] });
    const codeOf = (set: VendorIconSet): string | undefined => {
      try {
        registerVendorIcons(defaultIconProvider, set);
        return undefined;
      } catch (error) {
        return isCloudmapError(error) ? error.code : 'not-a-cloudmap-error';
      }
    };
    expect(codeOf(bad({ ref: 'Bad Ref' }))).toBe('E_ICON_INVALID_REF');
    expect(codeOf(bad({ id: 'wrong' }))).toBe('E_ICON_INVALID_SYMBOL');
    expect(codeOf(bad({ viewBox: 'abc' }))).toBe('E_ICON_INVALID_SYMBOL');
    expect(codeOf(bad({ body: '<script>alert(1)</script>' }))).toBe('E_ICON_UNSAFE_BODY');
    expect(codeOf(bad({ body: '<a href="https://x.invalid"><path d="M0 0"/></a>' }))).toBe('E_ICON_UNSAFE_BODY');
    expect(codeOf(bad({ body: '<path d="M0 0" onload="x()"/>' }))).toBe('E_ICON_UNSAFE_BODY');
    expect(codeOf(bad({ ref: 'lu:box', id: 'ic-lu-box' }))).toBe('E_ICON_REF_COLLISION');
    expect(codeOf({ ...acme, symbols: [vendorSymbol, vendorSymbol] })).toBe('E_ICON_REF_COLLISION');
    expect(codeOf({ ...acme, name: 'lucide' })).toBe('E_ICON_VENDOR_NAME_RESERVED');
    expect(codeOf(acme)).toBeUndefined();
  });

  it('createIconProvider without vendors equals the default chain', () => {
    const p = createIconProvider();
    expect(p.vendors).toEqual([]);
    expect(p.resolve({ kind: 'database' }).ref).toBe(defaultIconProvider.resolve({ kind: 'database' }).ref);
  });
});
