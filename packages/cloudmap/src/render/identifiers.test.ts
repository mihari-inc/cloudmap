// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { TEXT_ID_PATTERN, textIdentifiers } from './identifiers.js';

describe('textIdentifiers', () => {
  it('keeps clean ids, strips the others and never collides', () => {
    const ids = textIdentifiers(['na', 'n-a', 'N_A', '"><x>', '']);
    expect(ids.get('na')).toBe('na');
    // the unclean ids are assigned in sorted order: 'N_A' (upper case sorts first) then 'n-a'
    expect(ids.get('N_A')).toBe('na2');
    expect(ids.get('n-a')).toBe('na3');
    expect(ids.get('"><x>')).toBe('x');
    expect(ids.get('')).toBe('n');
    for (const value of ids.values()) expect(value).toMatch(TEXT_ID_PATTERN);
    expect(new Set(ids.values()).size).toBe(5);
  });

  it('steps around the reserved words of the target grammar', () => {
    const ids = textIdentifiers(['label', 'shape', 'Label'], new Set(['label', 'shape']));
    expect(ids.get('label')).toBe('label2');
    expect(ids.get('shape')).toBe('shape2');
    expect(ids.get('Label')).toBe('label3');
  });

  it('is deterministic whatever the input order', () => {
    expect([...textIdentifiers(['b', 'a-1', 'a1']).entries()]).toEqual([...textIdentifiers(['a1', 'b', 'a-1']).entries()]);
  });
});
