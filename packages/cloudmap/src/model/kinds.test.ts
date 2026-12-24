// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { KIND_CATEGORY, KNOWN_CATEGORIES, KNOWN_KINDS, UNKNOWN_KIND, categoryOf, isKnownCategory, isKnownKind } from './kinds.js';

describe('kinds and categories', () => {
  it('lists about 45-60 kinds including unknown, and exactly 13 categories', () => {
    expect(KNOWN_KINDS.length).toBeGreaterThanOrEqual(45);
    expect(KNOWN_KINDS.length).toBeLessThanOrEqual(60);
    expect(KNOWN_KINDS).toContain('unknown');
    expect(KNOWN_CATEGORIES).toHaveLength(13);
    expect(KNOWN_CATEGORIES).toContain('unknown');
  });

  it('maps every kind to a known category', () => {
    for (const kind of KNOWN_KINDS) {
      expect(isKnownCategory(KIND_CATEGORY[kind])).toBe(true);
    }
    expect(Object.keys(KIND_CATEGORY).sort()).toEqual([...KNOWN_KINDS].sort());
  });

  it('carries the kinds the Infrastructure preset and the Security preset rely on', () => {
    for (const k of ['volume', 'nat_gateway', 'internet_gateway', 'vpn_gateway', 'customer_gateway', 'network_acl', 'security_group']) {
      expect(isKnownKind(k)).toBe(true);
    }
  });

  it('categoryOf falls back to unknown for unregistered kinds', () => {
    expect(categoryOf('instance')).toBe('compute');
    expect(categoryOf('k8s_namespace')).toBe('management');
    expect(categoryOf('iam_role')).toBe('access_control');
    expect(categoryOf('something-new')).toBe('unknown');
    expect(UNKNOWN_KIND).toBe('unknown');
  });

  it('is frozen', () => {
    expect(Object.isFrozen(KNOWN_KINDS)).toBe(true);
    expect(Object.isFrozen(KIND_CATEGORY)).toBe(true);
  });
});
