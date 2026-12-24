// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { asArray, asRecord, asString, at, boolAt, isRecord, numberAt, recordAt, stringAt, stringMap } from './json.js';

describe('json narrowing helpers', () => {
  it('narrows records and rejects arrays and null', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord([1])).toBe(false);
    expect(isRecord(null)).toBe(false);
  });

  it('returns undefined instead of throwing on the wrong shape', () => {
    expect(asString(7)).toBeUndefined();
    expect(asRecord('x')).toBeUndefined();
    expect(asArray({ a: 1 })).toEqual([]);
  });

  it('walks dotted paths without touching the input', () => {
    const object = Object.freeze({ spec: { nodeName: 'node-a', replicas: 3, suspend: false } });
    expect(at(object, 'spec.nodeName')).toBe('node-a');
    expect(stringAt(object, 'spec.nodeName')).toBe('node-a');
    expect(numberAt(object, 'spec.replicas')).toBe(3);
    expect(boolAt(object, 'spec.suspend')).toBe(false);
    expect(recordAt(object, 'spec')).toEqual({ nodeName: 'node-a', replicas: 3, suspend: false });
    expect(stringAt(object, 'spec.missing.deep')).toBeUndefined();
  });

  it('indexes arrays with a numeric segment', () => {
    const object = Object.freeze({ spec: { containers: [{ image: 'a' }, { image: 'b' }] } });
    expect(stringAt(object, 'spec.containers.1.image')).toBe('b');
    expect(at(object, 'spec.containers.9')).toBeUndefined();
  });

  it('keeps only string values of a string map', () => {
    expect(stringMap({ a: 'x', b: 2, c: null })).toEqual({ a: 'x' });
    expect(stringMap(undefined)).toEqual({});
  });
});
