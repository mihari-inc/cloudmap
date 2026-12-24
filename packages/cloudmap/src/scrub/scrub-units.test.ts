// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { Resource, Snapshot } from '../model/index.js';
import { rawHash } from '../model/index.js';
import {
  DEFAULT_RAW_ALLOWLIST,
  KEEP_ALL,
  type RawAllowlist,
  allowlistProtects,
  applyAllowlist,
  lookupAllowlistRule,
  mergeAllowlist,
} from './allowlist.js';
import { REDACTED_MARKER, scrubRaw, scrubResource, scrubTags } from './index.js';
import { findSecretPattern, isHighEntropySecret, isEnvContainer, normalizeKey, sensitiveKeyRule, shannonEntropy } from './patterns.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const readSnapshot = (file: string): Snapshot => JSON.parse(readFileSync(`${fixturesDir}${file}`, 'utf8')) as Snapshot;
const awsSmall = readSnapshot('aws-small.json');
const k8sCluster = readSnapshot('k8s-cluster.json');

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

describe('allowlist', () => {
  it('looks rules up by version-less Kubernetes type key, then by verbatim type, case-insensitively', () => {
    expect(lookupAllowlistRule(DEFAULT_RAW_ALLOWLIST, 'kubernetes', 'v1/Pod')).toBeDefined();
    expect(lookupAllowlistRule(DEFAULT_RAW_ALLOWLIST, 'kubernetes', 'core/Pod')).toBeDefined();
    expect(lookupAllowlistRule(DEFAULT_RAW_ALLOWLIST, 'kubernetes', 'apps/v1beta2/Deployment')).toBeDefined();
    expect(lookupAllowlistRule(DEFAULT_RAW_ALLOWLIST, 'aws', 'aws::ec2::instance')).toBeDefined();
    expect(lookupAllowlistRule(DEFAULT_RAW_ALLOWLIST, 'aws', 'AWS::Nope::Nothing')).toBeUndefined();
    const custom: RawAllowlist = { 'v1/Pod': { keep: ['spec'] } };
    expect(lookupAllowlistRule(custom, 'kubernetes', 'v1/Pod')).toEqual({ keep: ['spec'] });
  });

  it('covers every type of the model fixtures so their raw survives unchanged', () => {
    for (const snapshot of [awsSmall, k8sCluster]) {
      for (const resource of snapshot.resources) {
        const result = scrubRaw(resource.raw, resource);
        expect(result.raw, `${resource.type}`).toEqual(resource.raw);
        expect(result.redactions, `${resource.type}`).toEqual([]);
      }
    }
  });

  it('matches path segments case- and separator-insensitively (SDK PascalCase vs Terraform snake_case)', () => {
    const rule = { keep: ['InstanceType', 'root_block_device[].volume_size'] };
    const result = applyAllowlist({ instance_type: 't3', RootBlockDevice: [{ VolumeSize: 8, Iops: 3000 }], Other: 1 }, rule);
    expect(result.value).toEqual({ instance_type: 't3', RootBlockDevice: [{ VolumeSize: 8 }] });
    expect(result.dropped).toEqual(['RootBlockDevice[0].Iops', 'Other']);
  });

  it('drops leaves the allowlist expects to be containers and elements that cannot hold the kept path', () => {
    const rule = { keep: ['spec.nodeName', 'items[].id'] };
    const result = applyAllowlist({ spec: 'a-string', items: [{ id: 1, x: 2 }, 'leaf', ['nested']] }, rule);
    expect(result.value).toEqual({ items: [{ id: 1 }] });
    expect(result.dropped).toEqual(['spec', 'items[0].x', 'items[1]', 'items[2]']);
  });

  it('filters a root array with a `[]` entry', () => {
    const result = applyAllowlist(['a', { b: 1, c: 2 }, [3]], { keep: ['[].b'] });
    expect(result.value).toEqual([{ b: 1 }]);
    expect(result.dropped).toEqual(['[0]', '[1].c', '[2]']);
  });

  it('applies key-prefix and keys-only refinements only where the value is an object', () => {
    const rule = {
      keep: ['metadata.annotations', 'parameters', 'list[].annotations'],
      keyPrefixes: { 'metadata.annotations': ['a.io/'], 'list[].annotations': ['ok/'] },
      keysOnly: ['parameters', 'metadata.annotations.missing'],
    };
    const raw = {
      metadata: { annotations: { 'a.io/x': '1', 'b.io/y': '2' } },
      parameters: 'scalar',
      list: [{ annotations: { 'ok/a': '1', 'no/b': '2' } }, { annotations: 'scalar' }, {}],
    };
    const result = applyAllowlist(raw, rule);
    expect(result.value).toEqual({
      metadata: { annotations: { 'a.io/x': '1' } },
      parameters: 'scalar',
      list: [{ annotations: { 'ok/a': '1' } }, { annotations: 'scalar' }, {}],
    });
    expect(result.dropped).toEqual(['metadata.annotations.b.io/y', 'list[0].annotations.no/b']);
    const shapeMismatch = applyAllowlist({ list: { x: 1 }, map: ['a'] }, { keep: [KEEP_ALL], keyPrefixes: { 'list[].annotations': ['a/'], 'map.inner': ['b/'] } });
    expect(shapeMismatch).toEqual({ value: { list: { x: 1 }, map: ['a'] }, dropped: [] });
    const keysOnly = applyAllowlist({ parameters: { a: 'x', b: 2 } }, { keep: [KEEP_ALL], keysOnly: ['parameters'] });
    expect(keysOnly.value).toEqual({ parameters: { a: REDACTED_MARKER, b: REDACTED_MARKER } });
    expect(keysOnly.dropped).toEqual(['parameters.a', 'parameters.b']);
  });

  it('reports whether a path is protected by an explicit entry or extended into by a deeper one', () => {
    const rule = { keep: ['containerDefinitions[].secrets[].valueFrom', 'private_key_id'] };
    expect(allowlistProtects(rule, ['containerDefinitions', '[]', 'secrets'])).toBe(true);
    expect(allowlistProtects(rule, ['containerdefinitions', '[]', 'secrets', '[]', 'valuefrom'])).toBe(true);
    expect(allowlistProtects(rule, ['PrivateKeyId'])).toBe(true);
    expect(allowlistProtects(rule, ['containerDefinitions', '[]', 'environment'])).toBe(false);
    expect(allowlistProtects(rule, ['containerDefinitions', '[]', 'secrets', '[]', 'valueFrom', 'deeper'])).toBe(false);
    expect(allowlistProtects({ keep: [KEEP_ALL] }, ['anything'])).toBe(false);
    expect(allowlistProtects(undefined, ['anything'])).toBe(false);
  });

  it('merges allowlists immutably with later rules replacing earlier ones per type', () => {
    const merged = mergeAllowlist(DEFAULT_RAW_ALLOWLIST, { 'AWS::EC2::Instance': { keep: ['x'] }, 'New::Type': { keep: [KEEP_ALL] } });
    expect(merged['AWS::EC2::Instance']).toEqual({ keep: ['x'] });
    expect(merged['New::Type']).toEqual({ keep: [KEEP_ALL] });
    expect(DEFAULT_RAW_ALLOWLIST['AWS::EC2::Instance']?.keep).not.toEqual(['x']);
    expect(Object.isFrozen(DEFAULT_RAW_ALLOWLIST)).toBe(true);
  });
});

describe('patterns', () => {
  it('computes Shannon entropy in bits per character', () => {
    expect(shannonEntropy('')).toBe(0);
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('ab')).toBe(1);
    expect(shannonEntropy('abcd')).toBe(2);
    expect(shannonEntropy('Zq9!xK2#pL8@vN4$wR7%tY3^uI6&')).toBeGreaterThan(4);
  });

  it('flags high-entropy values only under credential-like keys and above the length floor', () => {
    const secret = 'Zq9!xK2#pL8@vN4$wR7%tY3^uI6&';
    expect(isHighEntropySecret('api_key', secret)).toBe(true);
    expect(isHighEntropySecret('x-credential', secret)).toBe(true);
    expect(isHighEntropySecret('description', secret)).toBe(false);
    expect(isHighEntropySecret('api_key', 'Zq9!xK2#pL8@vN4$wR7%')).toBe(false);
    expect(isHighEntropySecret('api_key', 'a'.repeat(40))).toBe(false);
    expect(isHighEntropySecret(undefined, secret)).toBe(false);
  });

  it('identifies secret-shaped strings by a stable pattern id', () => {
    expect(findSecretPattern('AKIAIOSFODNN7EXAMPLE')).toBe('aws_access_key');
    expect(findSecretPattern('key AKIAIOSFODNN7EXAMPLE in text')).toBe('aws_access_key');
    expect(findSecretPattern('AKIAIOSFODNN7EXAMPL')).toBeUndefined();
    expect(findSecretPattern('-----BEGIN OPENSSH PRIVATE KEY-----')).toBe('pem_block');
    expect(findSecretPattern('xoxp-1-2-3')).toBe('slack_token');
    expect(findSecretPattern('ghp_abcdefghijklmnopqrstuvwxyz0123')).toBe('github_token');
    expect(findSecretPattern('glpat-abcdefghijklmnopqrstuvwxyz')).toBe('gitlab_token');
    expect(findSecretPattern('AIzaSyA1234567890abcdefghijklmnopqrstuv')).toBe('google_api_key');
    expect(findSecretPattern('mysql://root:pw@db:3306/app')).toBe('url_credentials');
    expect(findSecretPattern('jdbc:mysql://db/app?password=x')).toBe('jdbc_credentials');
    expect(findSecretPattern('DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abcdefghijklmnopqrstuvwxyz==;')).toBe('connection_string_key');
    expect(findSecretPattern('SharedAccessSignature=sv=2020&sig=abcdefghijklmnopqrstuvwxyz')).toBe('connection_string_key');
    expect(findSecretPattern('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).toBe('bearer_token');
    expect(findSecretPattern('https://example.com/health')).toBeUndefined();
    expect(findSecretPattern('postgres://db.internal:5432/app')).toBeUndefined();
    expect(findSecretPattern('Bearer short')).toBeUndefined();
    expect(findSecretPattern('')).toBeUndefined();
  });

  it('normalises keys and classifies sensitive key names', () => {
    expect(normalizeKey('User_Data-Base64')).toBe('userdatabase64');
    expect(sensitiveKeyRule('UserData')).toBe('user_data');
    expect(sensitiveKeyRule('user_data_base64')).toBe('user_data');
    expect(sensitiveKeyRule('custom_data')).toBe('user_data');
    expect(sensitiveKeyRule('metadata_startup_script')).toBe('user_data');
    expect(sensitiveKeyRule('cloud_init')).toBe('user_data');
    expect(sensitiveKeyRule('connection_string_secondary')).toBe('connection_string');
    expect(sensitiveKeyRule('PrivateKeyPem')).toBe('private_key');
    expect(sensitiveKeyRule('master_password')).toBe('password');
    expect(sensitiveKeyRule('passwd')).toBe('password');
    expect(sensitiveKeyRule('ClientSecret')).toBe('secret');
    expect(sensitiveKeyRule('id_token')).toBe('token');
    expect(sensitiveKeyRule('InstanceType')).toBeUndefined();
    expect(sensitiveKeyRule('keyName')).toBeUndefined();
    expect(sensitiveKeyRule('')).toBeUndefined();
  });

  it('memoises key classification in a bounded cache that survives a clear', () => {
    for (let i = 0; i < 20_010; i += 1) normalizeKey(`Key_${i}`);
    for (let i = 0; i < 20_010; i += 1) sensitiveKeyRule(`Field_${i}`);
    expect(normalizeKey('Key_5')).toBe('key5');
    expect(sensitiveKeyRule('Field_5')).toBeUndefined();
    expect(sensitiveKeyRule('Field_5')).toBeUndefined();
    expect(sensitiveKeyRule('api_token')).toBe('token');
  });

  it('recognises environment-variable containers', () => {
    expect(isEnvContainer('Variables', 'Environment')).toBe(true);
    expect(isEnvContainer('variables', 'environment')).toBe(true);
    expect(isEnvContainer('variables', 'other')).toBe(false);
    expect(isEnvContainer('env', undefined)).toBe(true);
    expect(isEnvContainer('Environment', 'containerDefinitions')).toBe(true);
    expect(isEnvContainer('envFrom', undefined)).toBe(false);
  });
});

describe('scrubTags', () => {
  it('redacts secret-shaped and high-entropy tag values, keeps the rest', () => {
    const tags = { env: 'prod', leaked: 'AKIAIOSFODNN7EXAMPLE', api_key: 'Zq9!xK2#pL8@vN4$wR7%tY3^uI6&', Name: 'web-1' };
    const result = scrubTags(tags);
    expect(result.tags).toEqual({ env: 'prod', leaked: REDACTED_MARKER, api_key: REDACTED_MARKER, Name: 'web-1' });
    expect(result.redactions).toEqual([
      { path: 'tags.leaked', reason: 'secret_pattern', rule: 'aws_access_key' },
      { path: 'tags.api_key', reason: 'high_entropy', rule: 'entropy' },
    ]);
    expect(scrubTags({ env: 'prod' })).toEqual({ tags: { env: 'prod' }, redactions: [] });
    expect(scrubTags({})).toEqual({ tags: {}, redactions: [] });
  });
});

describe('scrubResource', () => {
  const web1 = awsSmall.resources.find((r) => r.name === 'web-1') as Resource;

  it('returns the same resource when nothing had to change', async () => {
    const result = await scrubResource(web1);
    expect(result.resource).toBe(web1);
    expect(result.redactions).toEqual([]);
  });

  it('recomputes rawHash when raw changed and tags redactions carry the resource id', async () => {
    const planted: Resource = deepFreeze({
      ...web1,
      raw: { ...(web1.raw as Record<string, unknown>), UserData: 'cm-planted-u' },
      tags: { ...web1.tags, leaked: 'AKIAIOSFODNN7EXAMPLE' },
    });
    const result = await scrubResource(planted);
    expect(result.resource).not.toBe(planted);
    expect(result.resource.raw).toEqual(web1.raw);
    expect(result.resource.rawHash).toBe(await rawHash(web1.raw));
    expect(result.resource.tags).toEqual({ ...web1.tags, leaked: REDACTED_MARKER });
    expect(result.redactions.every((r) => r.resourceId === web1.id)).toBe(true);
    expect(result.redactions.map((r) => `${r.field} ${r.path}`)).toEqual(['raw UserData', 'tags tags.leaked']);
    expect(planted.raw).toEqual({ ...(web1.raw as Record<string, unknown>), UserData: 'cm-planted-u' });
  });

  it('keeps rawHash when only tags changed', async () => {
    const planted: Resource = { ...web1, tags: { leaked: 'xoxb-1-2-cm-planted' } };
    const result = await scrubResource(planted);
    expect(result.resource.rawHash).toBe(web1.rawHash);
    expect(result.resource.tags).toEqual({ leaked: REDACTED_MARKER });
  });
});

