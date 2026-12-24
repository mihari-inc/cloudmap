// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { Resource, Snapshot } from '../model/index.js';
import { FILTER_FIELDS, canonicalFilterField, compileFilter, evalFilter, matchFilter, resolveFilterField } from './eval.js';
import type { FilterNode } from './grammar.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const snapshot = JSON.parse(readFileSync(`${fixturesDir}aws-small.json`, 'utf8')) as Snapshot;
const byName = (name: string): Resource => {
  const found = snapshot.resources.find((r) => r.name === name);
  if (!found) throw new Error(`fixture resource ${name} missing`);
  return found;
};
const web1 = byName('web-1');
const web2 = byName('web-2');
const vpc = byName('prod-vpc');
const subnetA = byName('prod-public-a');

const matches = (filter: string, resource: Resource = web1): boolean => matchFilter(filter, resource);

describe('evalFilter — resource fields', () => {
  it.each<[string, boolean]>([
    ['type=ec2', true],
    ['type=EC2', true],
    ['type=AWS::EC2::Instance', true],
    ['type=aws::ec2::instance', true],
    ['type=instance', true],
    ['type=rds', false],
    ['kind=instance', true],
    ['category=compute', true],
    ['service=ec2', true],
    ['provider=aws', true],
    ['provider=gcp', false],
    [`id=${web1.id}`, true],
    [`id:${web1.id.slice(0, 8)}`, true],
    ['urn:cm:aws:123456789012', true],
    ['nativeId:arn:aws:ec2', true],
    ['native_id:arn:aws:ec2', true],
    ['arn:instance/i-0abc123def456789a', true],
    ['aka=i-0abc123def456789a', true],
    ['akas=eni-0f1e2d3c4b5a69788', true],
    ['alias=nope', false],
    ['name=web-1', true],
    ['name=WEB-1', true],
    ['name:web', true],
    ['name=~^web-\\d$', true],
    ['name=~^db', false],
    ['account=123456789012', true],
    ['region=eu-west-1', true],
    ['zone=eu-west-1a', true],
    [`parent=${web1.parentId ?? ''}`, true],
    [`parentId=${web1.parentId ?? ''}`, true],
    ['state=running', true],
    ['state!=running', false],
    ['exposure=public', true],
    ['ip=10.0.1.10', true],
    ['ip=52.18.1.10', true],
    ['ip:10.0.', true],
    ['private_ip=10.0.1.10', true],
    ['private_ip=52.18.1.10', false],
    ['public_ip=52.18.1.10', true],
    ['dns:amazonaws.com', true],
    ['port=443', true],
    ['ports=8080', true],
    ['port>8000', true],
    ['port>=8080', true],
    ['port<500', true],
    ['port<=443', true],
    ['port>9000', false],
    [`vpc=${web1.placement?.networkId ?? ''}`, true],
    [`network=${web1.placement?.networkId ?? ''}`, true],
    [`subnet=${web1.placement?.subnetId ?? ''}`, true],
    ['cpu>=2', true],
    ['cpu>2', false],
    ['memory>1000', true],
    ['mem<8192', true],
    ['created>2024-01-01', true],
    ['created<2020-01-01', false],
    ['source=aws-sdk', true],
  ])('%s → %s', (filter, expected) => {
    expect(matches(filter)).toBe(expected);
  });
});

describe('evalFilter — tags', () => {
  it.each<[string, boolean]>([
    ['env=prod', true],
    ['env=staging', false],
    ['Env=prod', true],
    ['tag:env=prod', true],
    ['tag:Env=prod', true],
    ['tag:env=PROD', true],
    ['tag:env=staging', false],
    ['tag:env:pro', true],
    ['tag:env!=prod', false],
    ['tag:missing!=x', true],
    ['tag:missing=x', false],
    ['missing!=x', true],
    ['missing=x', false],
    ['tag:Name=web-1', true],
    ['tag:name=web-1', true],
    ['tags:service=shop', true],
    ['tag:shop-web', true],
    ['tag:nothing-like-this', false],
    ['tag=env=prod', true],
    ['tag=env', false],
  ])('%s → %s', (filter, expected) => {
    expect(matches(filter)).toBe(expected);
  });

  it('prefers an exact tag key before a case-insensitive one', () => {
    const resource: Resource = { ...web1, tags: { Env: 'staging', env: 'prod' } };
    expect(matches('tag:env=prod', resource)).toBe(true);
    expect(matches('tag:Env=staging', resource)).toBe(true);
    expect(matches('tag:ENV=prod', resource)).toBe(true);
  });
});

describe('evalFilter — text search and boolean composition', () => {
  it.each<[string, boolean]>([
    ['web', true],
    ['WEB-1', true],
    ['"shop-web"', true],
    ['shop-web', true],
    ['10.0.1.10', true],
    ['i-0abc123def456789a', true],
    ['nope-nothing', false],
    ['NOT nope-nothing', true],
    ['type=ec2 AND env=prod', true],
    ['type=ec2 env=prod', true],
    ['type=ec2 AND env=staging', false],
    ['type=rds OR env=prod', true],
    ['type=rds OR env=staging', false],
    ['type=ec2 AND (env=prod OR env=staging)', true],
    ['NOT (type=ec2 AND env=prod)', false],
    ['NOT type=rds AND env=prod', true],
    ['', true],
  ])('%s → %s', (filter, expected) => {
    expect(matches(filter)).toBe(expected);
  });

  it('filters a whole snapshot the way a view does', () => {
    const predicate = compileFilter('type=ec2 AND (env=prod OR env=staging) AND exposure=public');
    expect(snapshot.resources.filter(predicate).map((r) => r.name)).toEqual(['web-1']);
    const instances = compileFilter('kind=instance');
    expect(snapshot.resources.filter(instances).map((r) => r.name)).toEqual(['web-1', 'web-2']);
    expect(matches('exposure=public', web2)).toBe(false);
    expect(matches('kind=network', vpc)).toBe(true);
    expect(matches('kind=subnet AND zone=eu-west-1a', subnetA)).toBe(true);
  });
});

describe('evalFilter — missing values, comparisons and regex edge cases', () => {
  const bare: Resource = {
    ...web1,
    tags: {},
    akas: [],
    createdAt: undefined,
    network: undefined,
    size: undefined,
    cost: undefined,
    placement: undefined,
    scope: { provider: 'aws', account: '123456789012' },
  };

  it.each<[string, boolean]>([
    ['cpu>1', false],
    ['cpu!=1', true],
    ['cpu=1', false],
    ['ip=10.0.1.10', false],
    ['ip!=10.0.1.10', true],
    ['port>1', false],
    ['region=eu-west-1', false],
    ['zone!=eu-west-1a', true],
    ['vpc!=x', true],
    ['created>2020', false],
    ['env=prod', false],
    ['name>a', true],
    ['name<a', false],
    ['name>=web-1', true],
    ['name<=web-1', true],
    ['name:""', true],
  ])('%s → %s on a sparse resource', (filter, expected) => {
    expect(matches(filter, bare)).toBe(expected);
  });

  it('compares numerically when both sides are numbers, lexicographically otherwise', () => {
    const resource: Resource = { ...web1, network: { privateIps: [], publicIps: [], dnsNames: [], ports: [9, 10] } };
    expect(matches('port>9', resource)).toBe(true);
    expect(matches('port>08', resource)).toBe(true);
    expect(matches('port<1e2', resource)).toBe(true);
    expect(matches('port>abc', resource)).toBe(false);
  });

  it('treats an invalid regular expression in a hand-built AST as a non-match', () => {
    const ast: FilterNode = { type: 'term', field: 'name', op: '=~', value: '[' };
    expect(evalFilter(ast, web1)).toBe(false);
  });

  it('treats a catastrophically backtracking pattern as a non-match instead of evaluating it', () => {
    const ast: FilterNode = { type: 'term', field: 'name', op: '=~', value: '(a+)+$' };
    const resource: Resource = { ...web1, name: `${'a'.repeat(60)}!` };
    const started = Date.now();
    expect(evalFilter(ast, resource)).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('treats an over-long pattern as a non-match', () => {
    const ast: FilterNode = { type: 'term', field: 'name', op: '=~', value: `^${'a|'.repeat(200)}b` };
    expect(evalFilter(ast, web1)).toBe(false);
  });

  it('accepts an AST as well as a string', () => {
    const ast: FilterNode = { type: 'term', field: 'name', op: '=', value: 'web-1' };
    expect(matchFilter(ast, web1)).toBe(true);
    expect(compileFilter(ast)(web2)).toBe(false);
    expect(evalFilter({ type: 'all' }, web2)).toBe(true);
  });

  it('throws the parser error for malformed input', () => {
    expect(() => matchFilter('(type=ec2', web1)).toThrowError(expect.objectContaining({ code: 'E_FILTER_SYNTAX' }));
  });
});

describe('evalFilter — host-resolved fields', () => {
  it('lets a host resolve fields the resource does not carry (security groups, …)', () => {
    const ctx = {
      resolveField: (field: string, resource: Resource): readonly string[] | undefined =>
        field === 'sg' && resource.id === web1.id ? ['sg-0123456789abcdef0'] : undefined,
    };
    expect(matchFilter('sg=sg-0123456789abcdef0', web1, ctx)).toBe(true);
    expect(matchFilter('sg=sg-0123456789abcdef0', web2, ctx)).toBe(false);
    expect(matchFilter('sg!=sg-0123456789abcdef0', web2, ctx)).toBe(true);
    expect(evalFilter({ type: 'term', field: 'sg', op: ':', value: 'sg-' }, web1, ctx)).toBe(true);
  });

  it('lets a host override a built-in field', () => {
    const ctx = { resolveField: (field: string): readonly string[] | undefined => (field === 'name' ? ['renamed'] : undefined) };
    expect(matchFilter('name=renamed', web1, ctx)).toBe(true);
    expect(matchFilter('name=web-1', web1, ctx)).toBe(false);
    expect(matchFilter('kind=instance', web1, ctx)).toBe(true);
  });
});

describe('field catalogue', () => {
  it('canonicalises aliases and keeps unknown fields verbatim', () => {
    expect(canonicalFilterField('nativeId')).toBe('native_id');
    expect(canonicalFilterField('NATIVEID')).toBe('native_id');
    expect(canonicalFilterField('arn')).toBe('native_id');
    expect(canonicalFilterField('akas')).toBe('aka');
    expect(canonicalFilterField('ports')).toBe('port');
    expect(canonicalFilterField('mem')).toBe('memory');
    expect(canonicalFilterField('network')).toBe('vpc');
    expect(canonicalFilterField('tag')).toBe('tags');
    expect(canonicalFilterField('env')).toBe('env');
    expect(canonicalFilterField('tag:env')).toBe('tag:env');
  });

  it('exposes every documented field with at least one alias and a description', () => {
    expect(FILTER_FIELDS.length).toBeGreaterThanOrEqual(25);
    for (const field of FILTER_FIELDS) {
      expect(field.aliases.length).toBeGreaterThan(0);
      expect(field.aliases).toContain(field.key);
      expect(field.description.length).toBeGreaterThan(0);
    }
    const keys = FILTER_FIELDS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('resolves every documented field on the fixture without throwing', () => {
    for (const field of FILTER_FIELDS) {
      const value = resolveFilterField(web1, field.key);
      expect(value === undefined || Array.isArray(value)).toBe(true);
    }
    expect(resolveFilterField(web1, 'type')).toEqual(['AWS::EC2::Instance', 'ec2', 'instance']);
    expect(resolveFilterField(web1, 'tag:env')).toEqual(['prod']);
    expect(resolveFilterField(web1, 'tags')).toEqual(['Name=web-1', 'env=prod', 'service=shop-web']);
    expect(resolveFilterField(web1, 'nothing')).toBeUndefined();
  });
});
