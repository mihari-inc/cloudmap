// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { E_FILTER_SYNTAX, type FilterNode, type FilterOp, printFilter } from './grammar.js';
import { parseFilter, parseFilterOrThrow } from './parse.js';

const term = (field: string, op: FilterOp, value: string): FilterNode => ({
  type: 'term',
  field,
  op,
  value,
});
const text = (value: string): FilterNode => ({ type: 'text', value });
const not = (operand: FilterNode): FilterNode => ({ type: 'not', operand });
const and = (...operands: FilterNode[]): FilterNode => ({ type: 'and', operands });
const or = (...operands: FilterNode[]): FilterNode => ({ type: 'or', operands });

const ok = (input: string): FilterNode => {
  const result = parseFilter(input);
  if (!result.ok) throw new Error(`expected ${JSON.stringify(input)} to parse: ${result.error.message}`);
  return result.ast;
};

describe('parseFilter — terms', () => {
  it.each<[string, FilterNode]>([
    ['type=ec2', term('type', '=', 'ec2')],
    ['type = ec2', term('type', '=', 'ec2')],
    ['  type=ec2  ', term('type', '=', 'ec2')],
    ['env:prod', term('env', ':', 'prod')],
    ['env!=prod', term('env', '!=', 'prod')],
    ['env != prod', term('env', '!=', 'prod')],
    ['name=~^web', term('name', '=~', '^web')],
    ['port>80', term('port', '>', '80')],
    ['cpu>=2', term('cpu', '>=', '2')],
    ['memory<1024', term('memory', '<', '1024')],
    ['cost<=10', term('cost', '<=', '10')],
    ['nativeId=arn:aws:ec2:eu-west-1:123456789012:instance/i-1', term('nativeId', '=', 'arn:aws:ec2:eu-west-1:123456789012:instance/i-1')],
    ['a==1', term('a', '=', '=1')],
    ['name="web 1"', term('name', '=', 'web 1')],
    ["name='web 1'", term('name', '=', 'web 1')],
    ['name="a\\"b"', term('name', '=', 'a"b')],
    ['name="a\\\\b"', term('name', '=', 'a\\b')],
    ['name=""', term('name', '=', '')],
    ['app.kubernetes.io/name=web', term('app.kubernetes.io/name', '=', 'web')],
  ])('%s', (input, expected) => {
    expect(ok(input)).toEqual(expected);
  });
});

describe('parseFilter — tag terms', () => {
  it.each<[string, FilterNode]>([
    ['tag:env=prod', term('tag:env', '=', 'prod')],
    ['tag:env = prod', term('tag:env', '=', 'prod')],
    ['tag:env!=prod', term('tag:env', '!=', 'prod')],
    ['tag:env:pro', term('tag:env', ':', 'pro')],
    ['tag:app.kubernetes.io/name=web', term('tag:app.kubernetes.io/name', '=', 'web')],
    ['tag:Name="web 1"', term('tag:Name', '=', 'web 1')],
    ['TAG:env=prod', term('tag:env', '=', 'prod')],
    ['tag:prod', term('tag', ':', 'prod')],
    ['tag:"a b"', term('tag', ':', 'a b')],
    ['tags:prod', term('tags', ':', 'prod')],
  ])('%s', (input, expected) => {
    expect(ok(input)).toEqual(expected);
  });
});

describe('parseFilter — bare text, empty input', () => {
  it.each<[string, FilterNode]>([
    ['prod', text('prod')],
    ['"connection reset"', text('connection reset')],
    ["'single quoted'", text('single quoted')],
    ['NOT prod', not(text('prod'))],
    ['prod web', and(text('prod'), text('web'))],
  ])('%s', (input, expected) => {
    expect(ok(input)).toEqual(expected);
  });

  it('parses an empty or blank expression as match-all', () => {
    expect(ok('')).toEqual({ type: 'all' });
    expect(ok('   \t\n')).toEqual({ type: 'all' });
  });
});

describe('parseFilter — boolean operators and precedence', () => {
  const a = term('a', '=', '1');
  const b = term('b', '=', '2');
  const c = term('c', '=', '3');

  it.each<[string, FilterNode]>([
    ['a=1 AND b=2', and(a, b)],
    ['a=1 and b=2', and(a, b)],
    ['a=1 OR b=2', or(a, b)],
    ['a=1 Or b=2', or(a, b)],
    ['NOT a=1', not(a)],
    ['not a=1', not(a)],
    ['NOT NOT a=1', not(not(a))],
    ['a=1 OR b=2 AND c=3', or(a, and(b, c))],
    ['a=1 AND b=2 OR c=3', or(and(a, b), c)],
    ['NOT a=1 AND b=2', and(not(a), b)],
    ['NOT (a=1 AND b=2)', not(and(a, b))],
    ['a=1 AND b=2 AND c=3', and(a, b, c)],
    ['a=1 OR b=2 OR c=3', or(a, b, c)],
    ['(a=1 OR b=2) AND c=3', and(or(a, b), c)],
    ['((a=1))', a],
    ['( a=1 )', a],
    ['a=1 b=2', and(a, b)],
    ['a=1 b=2 OR c=3', or(and(a, b), c)],
    ['NOT a=1 b=2', and(not(a), b)],
    ['a=1 (b=2 OR c=3)', and(a, or(b, c))],
    ['type=ec2 AND (env=prod OR env=staging)', and(term('type', '=', 'ec2'), or(term('env', '=', 'prod'), term('env', '=', 'staging')))],
  ])('%s', (input, expected) => {
    expect(ok(input)).toEqual(expected);
  });
});

describe('parseFilter — malformed input reports a position', () => {
  it.each<[string, number, RegExp]>([
    ['type=', 5, /value/i],
    ['type= ', 6, /value/i],
    ['=ec2', 0, /operator/i],
    ['(a=1', 4, /\)/],
    ['a=1)', 3, /\)/],
    ['a=1 AND', 7, /expression/i],
    ['a=1 AND ', 8, /expression/i],
    ['AND a=1', 0, /expression/i],
    ['OR', 0, /expression/i],
    ['a=1 OR OR b=2', 7, /expression/i],
    ['"unterminated', 0, /quote/i],
    ["name='oops", 5, /quote/i],
    ['name=~"["', 6, /regular expression/i],
    ['name=~[', 6, /regular expression/i],
    ['name=~"(a+)+"', 6, /too complex/i],
    ['name=~"(a|aa)*"', 6, /too complex/i],
    [`name=~"${'a'.repeat(201)}"`, 6, /too long/i],
    ['()', 1, /expression/i],
    ['a=1 )', 4, /\)/],
    ['tag:', 4, /value/i],
    ['tag:env=', 8, /value/i],
    ['NOT', 3, /expression/i],
    ['a=1 NOT', 7, /expression/i],
  ])('%s → position %i', (input, position, message) => {
    const result = parseFilter(input);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.position).toBe(position);
    expect(result.error.message).toMatch(message);
    expect(result.error.input).toBe(input);
  });

  it('parseFilterOrThrow throws a CloudmapError carrying the code and the position', () => {
    expect(() => parseFilterOrThrow('(a=1')).toThrowError(expect.objectContaining({ code: E_FILTER_SYNTAX, position: 4 }));
    try {
      parseFilterOrThrow('type=');
    } catch (error) {
      expect(isCloudmapError(error)).toBe(true);
    }
    expect(parseFilterOrThrow('a=1')).toEqual(term('a', '=', '1'));
  });
});

describe('printFilter', () => {
  it.each<[string, string]>([
    ['type=ec2 AND (env=prod OR env=staging)', 'type=ec2 AND (env=prod OR env=staging)'],
    ['a=1 OR b=2 AND c=3', 'a=1 OR b=2 AND c=3'],
    ['(a=1 OR b=2) AND c=3', '(a=1 OR b=2) AND c=3'],
    ['NOT (a=1 AND b=2)', 'NOT (a=1 AND b=2)'],
    ['NOT a=1 AND b=2', 'NOT a=1 AND b=2'],
    ['NOT (a=1 OR b=2)', 'NOT (a=1 OR b=2)'],
    ['NOT NOT a=1', 'NOT NOT a=1'],
    ['name = "web 1"', 'name="web 1"'],
    ['name=""', 'name=""'],
    ['"connection reset"', '"connection reset"'],
    ['prod', 'prod'],
    ['NOT prod', 'NOT prod'],
    ['a=1 b=2', 'a=1 AND b=2'],
    ['tag:env=prod', 'tag:env=prod'],
    ['tag:prod', 'tag:prod'],
    ['name="a\\"b"', 'name="a\\"b"'],
    ['a=1 AND (b=2 AND c=3)', 'a=1 AND (b=2 AND c=3)'],
    ['', ''],
  ])('%s → %s', (input, expected) => {
    expect(printFilter(ok(input))).toBe(expected);
  });

  it('quotes values that would otherwise be read as keywords, operators or parentheses', () => {
    expect(printFilter(term('a', '=', 'AND'))).toBe('a="AND"');
    expect(printFilter(term('a', '=', 'x)y'))).toBe('a="x)y"');
    expect(printFilter(text('or'))).toBe('"or"');
    expect(printFilter(text('a=b'))).toBe('"a=b"');
    expect(printFilter(text(''))).toBe('""');
  });
});
