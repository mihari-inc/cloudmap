// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { envEdges, envMapOf, isResourceReference } from './env-heuristic.js';

describe('isResourceReference', () => {
  it('accepts an ARN and an AWS endpoint', () => {
    expect(isResourceReference('arn:aws:sqs:eu-west-1:1:orders')).toBe(true);
    expect(isResourceReference('https://sqs.eu-west-1.amazonaws.com/1/orders')).toBe(true);
    expect(isResourceReference('orders.abcdef.eu-west-1.rds.amazonaws.com:5432')).toBe(true);
    expect(isResourceReference('d111111abcdef8.cloudfront.net')).toBe(true);
  });

  it('rejects anything that cannot name an AWS resource', () => {
    expect(isResourceReference('AKIAIOSFODNN7EXAMPLE')).toBe(false);
    expect(isResourceReference('hunter2')).toBe(false);
    expect(isResourceReference('postgres://user:pass@db.internal:5432/app')).toBe(false);
    expect(isResourceReference('')).toBe(false);
  });
});

describe('envEdges', () => {
  it('keeps the names, sorted, and never the values', () => {
    const extract = envEdges('id', { DB_PASSWORD: 'hunter2', TABLE: 'arn:aws:dynamodb:eu-west-1:1:table/orders', API: 'x' });
    expect(extract.names).toEqual(['API', 'DB_PASSWORD', 'TABLE']);
    expect(JSON.stringify(extract.names)).not.toContain('hunter2');
  });

  it('emits a pending inferred edge only for a value that can name a resource', () => {
    const extract = envEdges('id', { DB_PASSWORD: 'hunter2', TABLE: 'arn:aws:dynamodb:eu-west-1:1:table/orders' });
    expect(extract.pending).toEqual([
      { type: 'depends_on', from: 'id', toAka: 'arn:aws:dynamodb:eu-west-1:1:table/orders', confidence: 'inferred' },
    ]);
  });

  it('produces nothing for an empty environment', () => {
    expect(envEdges('id', {})).toEqual({ names: [], pending: [] });
  });
});

describe('envMapOf', () => {
  it('turns the ECS name/value list into a map and skips nameless entries', () => {
    expect(envMapOf([{ name: 'A', value: '1' }, { value: 'orphan' }, { name: 'B' }])).toEqual({ A: '1', B: '' });
  });
});
