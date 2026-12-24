// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { ADVANCE_EM, DEFAULT_ADVANCE_EM, ELLIPSIS, advanceEm, fitText, measureText } from './metrics.js';

const LABEL_FONT = 11;

describe('advance widths', () => {
  it('measures the bundled font instead of assuming one ratio per character', () => {
    expect(advanceEm('.')).toBeCloseTo(0.205, 3);
    expect(advanceEm('m')).toBeCloseTo(0.841, 3);
    expect(advanceEm('W')).toBeCloseTo(0.84, 3);
    expect(advanceEm('i')).toBeCloseTo(0.278, 3);
    expect(advanceEm(ELLIPSIS)).toBeCloseTo(0.696, 3);
  });

  it('falls back to a nominal advance for characters outside the table', () => {
    expect(ADVANCE_EM['漢']).toBeUndefined();
    expect(advanceEm('漢')).toBe(DEFAULT_ADVANCE_EM);
  });

  it('measureText sums the advances at the requested size', () => {
    expect(measureText('', 11)).toBe(0);
    expect(measureText('mm', 10)).toBeCloseTo(16.82, 2);
    expect(measureText('..', 10)).toBeCloseTo(4.1, 2);
  });
});

describe('fitText', () => {
  it('keeps a label that fits untouched', () => {
    expect(fitText('api-1', 120, LABEL_FONT)).toBe('api-1');
  });

  it('uses the width it has instead of a flat character budget', () => {
    // 'ip-10-0-1-10.eu-west-1.compute.internal' in the 108px budget of a 120px tile:
    // the flat 0.55 em/char rule stopped at 17 characters and wasted 22px.
    const fitted = fitText('ip-10-0-1-10.eu-west-1.compute.internal', 108, LABEL_FONT);
    expect([...fitted].length).toBeGreaterThanOrEqual(21);
    expect(measureText(fitted, LABEL_FONT)).toBeLessThanOrEqual(108);
  });

  it('never overruns the box for wide glyphs', () => {
    for (const name of ['WMS-MAIN-WAREHOUSE-EU', 'MMMMMMMMMMMMMMMMMMMMM', 'SAP-PRD-DBWORKER-0001']) {
      const fitted = fitText(name, 108, LABEL_FONT);
      expect(measureText(fitted, LABEL_FONT), name).toBeLessThanOrEqual(108);
    }
  });

  it('keeps the tail in middle mode so sibling names stay distinguishable', () => {
    const names = ['database-euwest1000303-004', 'database-euwest1000303-007'];
    const fitted = names.map((name) => fitText(name, 108, LABEL_FONT, 'middle'));
    expect(new Set(fitted).size).toBe(2);
    for (const value of fitted) {
      expect(value).toContain(ELLIPSIS);
      expect(measureText(value, LABEL_FONT)).toBeLessThanOrEqual(108);
    }
  });

  it('degrades to the ellipsis alone when nothing fits', () => {
    expect(fitText('mmmm', 2, LABEL_FONT)).toBe(ELLIPSIS);
    expect(fitText('mmmm', 0, LABEL_FONT)).toBe(ELLIPSIS);
  });

  it('is pure and deterministic', () => {
    const value = 'database-euwest1000303-004';
    expect(fitText(value, 108, LABEL_FONT, 'middle')).toBe(fitText(value, 108, LABEL_FONT, 'middle'));
    expect(value).toBe('database-euwest1000303-004');
  });
});
