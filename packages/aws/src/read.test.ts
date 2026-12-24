// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
  at,
  isObject,
  readBoolean,
  readFirstString,
  readNumber,
  readObjects,
  readString,
  readStrings,
  readTags,
  readTagsAt,
  readWrapped,
} from './read.js';

describe('readers', () => {
  it('walks a dotted path and stops at the first missing step', () => {
    expect(at({ a: { b: { c: 1 } } }, 'a.b.c')).toBe(1);
    expect(at({ a: 1 }, 'a.b.c')).toBeUndefined();
    expect(at({ a: 1 }, '')).toEqual({ a: 1 });
  });

  it('reads typed scalars and rejects the wrong type', () => {
    const source = { s: 'x', empty: '', n: 2, nan: Number.NaN, b: false };
    expect(readString(source, 's')).toBe('x');
    expect(readString(source, 'empty')).toBeUndefined();
    expect(readString(source, 'n')).toBeUndefined();
    expect(readNumber(source, 'n')).toBe(2);
    expect(readNumber(source, 'nan')).toBeUndefined();
    expect(readBoolean(source, 'b')).toBe(false);
    expect(readBoolean(source, 's')).toBeUndefined();
  });

  it('never throws on a missing or mis-typed collection', () => {
    expect(readObjects(undefined, 'a.b')).toEqual([]);
    expect(readStrings({ a: 'not an array' }, 'a')).toEqual([]);
    expect(readStrings({ a: ['x', 3, '', null] }, 'a')).toEqual(['x']);
    expect(readObjects({ a: [{ x: 1 }, 'skip'] }, 'a')).toEqual([{ x: 1 }]);
    expect(isObject([])).toBe(false);
    expect(isObject(null)).toBe(false);
  });

  it('unwraps a payload member, or yields an empty object', () => {
    expect(readWrapped({ Table: { TableName: 'orders' } }, 'Table')).toEqual({ TableName: 'orders' });
    expect(readWrapped({ Table: 'nope' }, 'Table')).toEqual({});
    expect(readWrapped(undefined, 'Table')).toEqual({});
    expect(readWrapped({ a: { b: { c: 1 } } }, 'a.b')).toEqual({ c: 1 });
  });

  it('takes the first candidate path that holds a string', () => {
    expect(readFirstString({ b: 'second' }, ['a', 'b'])).toBe('second');
    expect(readFirstString({}, ['a', 'b'])).toBeUndefined();
  });
});

describe('readTags', () => {
  it('accepts the Key/Value list shape', () => {
    expect(readTags([{ Key: 'env', Value: 'prod' }, { Key: 'team' }])).toEqual({ env: 'prod', team: '' });
  });

  it('accepts the lower-case key/value list shape', () => {
    expect(readTags([{ key: 'env', value: 'prod' }])).toEqual({ env: 'prod' });
  });

  it('accepts the plain map shape and drops non-string values', () => {
    expect(readTags({ env: 'prod', n: 3 })).toEqual({ env: 'prod' });
  });

  it('returns an empty map for anything else', () => {
    expect(readTags(undefined)).toEqual({});
    expect(readTags('nope')).toEqual({});
  });

  it('takes the first path that yields tags', () => {
    expect(readTagsAt({ Tags: [], TagList: [{ Key: 'a', Value: 'b' }] }, ['Tags', 'TagList'])).toEqual({ a: 'b' });
  });
});
