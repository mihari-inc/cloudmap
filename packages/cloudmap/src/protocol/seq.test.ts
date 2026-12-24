// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { FIRST_SEQ, acceptSeq, classifySeq, initialSeqState, isReplay, isValidSeq, nextSeq, parseSeq } from './seq.js';

describe('seq', () => {
  it('starts at 1 and is strictly monotonic per agent', () => {
    expect(FIRST_SEQ).toBe(1);
    const s0 = initialSeqState();
    const { seq: a, state: s1 } = nextSeq(s0);
    const { seq: b, state: s2 } = nextSeq(s1);
    expect([a, b]).toEqual([1, 2]);
    expect(s0.lastSeq).toBe(0); // inputs are never mutated
    expect(s2.lastSeq).toBe(2);
    expect(nextSeq(initialSeqState(41)).seq).toBe(42);
  });

  it('classifies incoming sequence numbers against the last accepted one', () => {
    expect(classifySeq(5, 6)).toBe('accept');
    expect(classifySeq(5, 9)).toBe('accept'); // gaps are allowed (a chunked seq may have been swept)
    expect(classifySeq(5, 5)).toBe('replay');
    expect(classifySeq(5, 1)).toBe('replay');
    expect(classifySeq(0, 0)).toBe('invalid');
    expect(classifySeq(5, 5.5)).toBe('invalid');
    expect(classifySeq(5, Number.NaN)).toBe('invalid');
    expect(classifySeq(5, -1)).toBe('invalid');
    expect(isReplay(5, 3)).toBe(true);
    expect(isReplay(5, 6)).toBe(false);
  });

  it('acceptSeq advances only on accept and leaves the state untouched otherwise', () => {
    const s = initialSeqState(3);
    const replay = acceptSeq(s, 2);
    expect(replay).toEqual({ decision: 'replay', state: s });
    const ok = acceptSeq(s, 4);
    expect(ok.decision).toBe('accept');
    expect(ok.state.lastSeq).toBe(4);
    expect(s.lastSeq).toBe(3);
  });

  it('parses the X-Cloudmap-Seq header strictly', () => {
    expect(parseSeq('1')).toBe(1);
    expect(parseSeq('123456')).toBe(123_456);
    expect(parseSeq('0')).toBeUndefined();
    expect(parseSeq('01')).toBeUndefined();
    expect(parseSeq('1e3')).toBeUndefined();
    expect(parseSeq(' 1')).toBeUndefined();
    expect(parseSeq('')).toBeUndefined();
    expect(parseSeq('99999999999999999999')).toBeUndefined();
    expect(isValidSeq(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(isValidSeq(Number.MAX_SAFE_INTEGER + 2)).toBe(false);
  });
});
