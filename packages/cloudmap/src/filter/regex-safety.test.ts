// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { MAX_FILTER_REGEX_LENGTH, compileFilterRegex, filterRegexRejection } from './regex-safety.js';

describe('filterRegexRejection — accepted patterns', () => {
  it.each<string>([
    '^web-\\d+$',
    'web',
    '(web|db)-\\d+',
    '[a-z]+@[a-z]+\\.example',
    '^(prod)$',
    'a+',
    '\\(a+\\)+',
    '[+*]+',
    '(a[+*])+',
    '(?:abc)+',
    '(a+)?',
    '(a+){1}',
    'a'.repeat(MAX_FILTER_REGEX_LENGTH),
  ])('accepts %s', (pattern) => {
    expect(filterRegexRejection(pattern)).toBeUndefined();
    expect(compileFilterRegex(pattern)).toBeInstanceOf(RegExp);
  });

  it('compiles case-insensitively', () => {
    expect(compileFilterRegex('^WEB')?.test('web-1')).toBe(true);
  });
});

describe('filterRegexRejection — rejected patterns', () => {
  it.each<[string, RegExp]>([
    ['[', /invalid regular expression/i],
    ['(', /invalid regular expression/i],
    ['a{2,1}', /invalid regular expression/i],
    ['a'.repeat(MAX_FILTER_REGEX_LENGTH + 1), /regular expression is too long/i],
    ['(a+)+$', /regular expression is too complex/i],
    ['(a*)*b', /regular expression is too complex/i],
    ['(a|aa)+', /regular expression is too complex/i],
    ['([a-z]+)*', /regular expression is too complex/i],
    ['(x+x+)+y', /regular expression is too complex/i],
    ['((a+))+', /regular expression is too complex/i],
    ['(?:a+)+', /regular expression is too complex/i],
    ['(a+){2,}', /regular expression is too complex/i],
    ['(a?)*', /regular expression is too complex/i],
  ])('rejects %s', (pattern, message) => {
    expect(filterRegexRejection(pattern)).toMatch(message);
    expect(compileFilterRegex(pattern)).toBeUndefined();
  });

  it('rejects a catastrophic pattern before it can be matched', () => {
    const start = Date.now();
    expect(compileFilterRegex('(a+)+$')).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(50);
  });

  it('is pure: the same pattern always yields the same verdict', () => {
    expect(filterRegexRejection('(a+)+')).toBe(filterRegexRejection('(a+)+'));
  });
});
