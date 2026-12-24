// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ORDER_KEY_ALPHABET, ORDER_KEY_PATTERN, FIRST_ORDER_KEY, generateKeyBetween, isOrderKey } from './order.js';

describe('generateKeyBetween — known vectors', () => {
  it('mints the first key when both bounds are absent', () => {
    expect(generateKeyBetween(undefined, undefined)).toBe(FIRST_ORDER_KEY);
    expect(FIRST_ORDER_KEY).toBe('a0');
  });

  it('appends after a key and prepends before one', () => {
    expect(generateKeyBetween('a0', undefined)).toBe('a1');
    expect(generateKeyBetween('a1', undefined)).toBe('a2');
    expect(generateKeyBetween(undefined, 'a0')).toBe('Zz');
    expect(generateKeyBetween(undefined, 'Zz')).toBe('Zy');
  });

  it('splits the fractional part between two adjacent integer keys', () => {
    expect(generateKeyBetween('a0', 'a1')).toBe('a0V');
    expect(generateKeyBetween('a0', 'a0V')).toBe('a0G');
    expect(generateKeyBetween('a0V', 'a1')).toBe('a0l');
  });

  it('crosses the magnitude boundaries in both directions', () => {
    expect(generateKeyBetween('az', undefined)).toBe('b00');
    expect(generateKeyBetween(undefined, 'Zz')).toBe('Zy');
    expect(generateKeyBetween(undefined, 'Z0')).toBe('Yzz');
  });

  it('rejects a reversed or equal pair, and any malformed bound', () => {
    expect(() => generateKeyBetween('a1', 'a0')).toThrow();
    expect(() => generateKeyBetween('a0', 'a0')).toThrow();
    expect(() => generateKeyBetween('a00', undefined)).toThrow();
    expect(() => generateKeyBetween('', undefined)).toThrow();
    expect(() => generateKeyBetween('0', undefined)).toThrow();
  });
});

describe('order keys are stable strings', () => {
  it('is a pure function of its bounds — same inputs, same string, every call', () => {
    const once = generateKeyBetween('a0', 'a1');
    expect(generateKeyBetween('a0', 'a1')).toBe(once);
    expect(generateKeyBetween('a0', 'a1')).toBe(once);
    expect(typeof once).toBe('string');
  });

  it('only ever emits alphabet characters and never a trailing zero', () => {
    const keys = [generateKeyBetween(undefined, undefined), generateKeyBetween('a0', 'a1'), generateKeyBetween(undefined, 'Z0')];
    for (const key of keys) {
      expect(key).toMatch(ORDER_KEY_PATTERN);
      expect(isOrderKey(key)).toBe(true);
      expect([...key].every((c) => ORDER_KEY_ALPHABET.includes(c))).toBe(true);
    }
  });

  it('sorts by plain lexicographic string comparison — no numeric parsing anywhere', () => {
    const ascending = ['Yzz', 'Z0', 'Zz', 'a0', 'a0G', 'a0V', 'a1', 'az', 'b00'];
    expect([...ascending].sort()).toEqual(ascending);
  });
});

/** Rebuilds an ordered list by inserting `value` at `at`, minting the key between its new neighbours. */
const insertAt = (keys: readonly string[], at: number): readonly string[] => {
  const key = generateKeyBetween(keys[at - 1], keys[at]);
  return [...keys.slice(0, at), key, ...keys.slice(at)];
};

describe('fractional indexing properties', () => {
  it('a generated key sorts strictly between its two bounds', () => {
    fc.assert(
      fc.property(fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 60 }), (positions) => {
        const list = positions.reduce<readonly string[]>((keys, position) => insertAt(keys, Math.min(position, keys.length)), []);
        expect([...list].sort()).toEqual([...new Set(list)].sort());
        expect([...list].sort()).toEqual([...list].sort());
        for (let i = 1; i < list.length; i += 1) expect(list[i - 1]! < list[i]!).toBe(true);
      }),
      { numRuns: 40 },
    );
  });

  it('repeated insertion at the same position keeps working', () => {
    const state = Array.from({ length: 300 }).reduce<readonly string[]>((keys) => insertAt(keys, Math.min(1, keys.length)), []);
    expect(state).toHaveLength(300);
    expect(new Set(state).size).toBe(300);
    for (let i = 1; i < state.length; i += 1) expect(state[i - 1]! < state[i]!).toBe(true);
  });

  it('keeps working when every insertion lands at the head or at the tail', () => {
    const head = Array.from({ length: 120 }).reduce<readonly string[]>((keys) => insertAt(keys, 0), []);
    const tail = Array.from({ length: 120 }).reduce<readonly string[]>((keys) => insertAt(keys, keys.length), []);
    for (const list of [head, tail]) {
      expect(new Set(list).size).toBe(120);
      for (let i = 1; i < list.length; i += 1) expect(list[i - 1]! < list[i]!).toBe(true);
    }
  });
});
