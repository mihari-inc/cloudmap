// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CONFIDENCES, CONFIDENCE_LABELS, USAGE_DEPENDS_TEXT, contributesToTotal, isPriced, weakest } from './confidence.js';

describe('confidence', () => {
  it('ships exactly the four tags of the design', () => {
    expect(CONFIDENCES).toEqual(['live', 'static', 'usage', 'free']);
    for (const tag of CONFIDENCES) expect(CONFIDENCE_LABELS[tag]).toMatch(/\S/);
  });

  it('only live and static carry a priced number', () => {
    expect(isPriced('live')).toBe(true);
    expect(isPriced('static')).toBe(true);
    expect(isPriced('usage')).toBe(false);
    expect(isPriced('free')).toBe(false);
  });

  it('a usage component never contributes to a total, a free one contributes a real zero', () => {
    expect(contributesToTotal('usage')).toBe(false);
    expect(contributesToTotal('free')).toBe(true);
    expect(contributesToTotal('live')).toBe(true);
  });

  it('rolls up to the least certain tag present', () => {
    expect(weakest(['live', 'free'])).toBe('live');
    expect(weakest(['live', 'static'])).toBe('static');
    expect(weakest(['static', 'usage'])).toBe('usage');
    expect(weakest([])).toBe('free');
  });

  it('names the sentence a usage component renders instead of a number', () => {
    expect(USAGE_DEPENDS_TEXT).toBe('depends on usage');
  });
});
