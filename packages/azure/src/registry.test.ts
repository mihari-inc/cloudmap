// SPDX-License-Identifier: MIT
import { AZURE_TYPES } from '@mihari/cloudmap';
import { ICON_REF_PATTERN, hasTier1Symbol, tier1Symbol } from '@mihari/cloudmap/icons';
import { describe, expect, it } from 'vitest';

import { typeInfo } from './registry.js';

describe('the Azure registry', () => {
  it('ships a substantial catalogue', () => {
    expect(AZURE_TYPES.length).toBeGreaterThanOrEqual(150);
  });

  it('has no duplicate type', () => {
    expect(new Set(AZURE_TYPES.map((entry) => entry.type)).size).toBe(AZURE_TYPES.length);
  });

  it('spells every type lower-cased, as Azure Resource Graph returns it', () => {
    for (const entry of AZURE_TYPES) expect(entry.type).toBe(entry.type.toLowerCase());
  });

  it('resolves EVERY row to a known kind through the package registry', () => {
    for (const entry of AZURE_TYPES) {
      const resolved = typeInfo(entry.type);
      expect(resolved.known, entry.type).toBe(true);
      expect(resolved.kind, entry.type).toBe(entry.kind);
      expect(resolved.category, entry.type).toBe(entry.category);
      expect(resolved.service, entry.type).not.toBe('');
    }
  });

  it('resolves EVERY row to a bundled icon, so no row draws a blank tile', () => {
    for (const entry of AZURE_TYPES) {
      expect(entry.icon, entry.type).toMatch(ICON_REF_PATTERN);
      // A row whose icon is not in the bundled tier-1 set would fall back to
      // the plain tile at render time — a silently blank node on the map.
      expect(hasTier1Symbol(entry.icon ?? ''), `${entry.type} -> ${String(entry.icon)}`).toBe(true);
      expect(tier1Symbol(entry.icon ?? '')?.body.length, entry.type).toBeGreaterThan(0);
    }
  });

  it('resolves an unregistered Azure type without throwing', () => {
    const resolved = typeInfo('microsoft.quantum/workspaces');
    expect(resolved.known).toBe(false);
    expect(resolved.kind).toBe('unknown');
  });
});
