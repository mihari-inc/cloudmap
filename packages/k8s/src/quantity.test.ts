// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { parseCpu, parseMemoryMb, parseStorageGb } from './quantity.js';

describe('Kubernetes quantities', () => {
  it('reads cpu in cores and millicores', () => {
    expect(parseCpu('2')).toBe(2);
    expect(parseCpu('1930m')).toBe(1.93);
    expect(parseCpu('500m')).toBe(0.5);
    expect(parseCpu(7)).toBe(7);
    expect(parseCpu('lots')).toBeUndefined();
  });

  it('reads memory in binary and decimal suffixes', () => {
    expect(parseMemoryMb('512Mi')).toBe(512);
    expect(parseMemoryMb('1Gi')).toBe(1024);
    expect(parseMemoryMb('3963084Ki')).toBeCloseTo(3870.2, 1);
    expect(parseMemoryMb('1000000')).toBeCloseTo(0.95, 2);
    expect(parseMemoryMb(undefined)).toBeUndefined();
  });

  it('reads storage in gibibytes', () => {
    expect(parseStorageGb('20Gi')).toBe(20);
    expect(parseStorageGb('1Ti')).toBe(1024);
    expect(parseStorageGb('nope')).toBeUndefined();
  });
});
