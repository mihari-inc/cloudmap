// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { buildView, describeView, parseGroupBy } from './view.js';

describe('parseGroupBy', () => {
  it('splits on commas and drops blanks and spacing', () => {
    expect(parseGroupBy('account, vpc ,,subnet')).toEqual(['account', 'vpc', 'subnet']);
    expect(parseGroupBy(undefined)).toEqual([]);
    expect(parseGroupBy('  ')).toEqual([]);
  });
});

describe('buildView', () => {
  it('is undefined when neither flag was given, so the pipeline keeps its defaults', () => {
    expect(buildView({})).toBeUndefined();
    expect(buildView({ filter: '   ' })).toBeUndefined();
  });

  it('builds a 2d view from the two flags', () => {
    const view = buildView({ filter: 'kind=instance', groupBy: 'account,vpc' });
    expect(view).toEqual({
      name: 'cli',
      filter: 'kind=instance',
      groupBy: ['account', 'vpc'],
      projection: '2d',
      excludedKinds: [],
    });
  });

  it('refuses a --group-by that names no key', () => {
    expect(() => buildView({ groupBy: ' , ' })).toThrow(/--group-by/);
  });

  it('reports a filter syntax error before anything is laid out', () => {
    expect(() => buildView({ filter: 'kind=' })).toThrow();
  });
});

describe('describeView', () => {
  it('names only the parts that were given', () => {
    expect(describeView({ name: 'cli', filter: 'kind=vpc', groupBy: [], projection: '2d', excludedKinds: [] })).toBe(
      'filter kind=vpc',
    );
    expect(describeView({ name: 'cli', filter: '', groupBy: ['account'], projection: '2d', excludedKinds: [] })).toBe(
      'group by account',
    );
  });
});
