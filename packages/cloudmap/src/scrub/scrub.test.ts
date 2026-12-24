// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { ProviderId, Snapshot } from '../model/index.js';
import { canonicalJson, contentHash, rawHash } from '../model/index.js';
import corpus from './__fixtures__/planted.json' with { type: 'json' };
import { DEFAULT_RAW_ALLOWLIST, KEEP_ALL, type RawAllowlist, mergeAllowlist } from './allowlist.js';
import { MAX_RAW_BYTES, type Redaction, type RedactionReason, REDACTED_MARKER, scrub, scrubRaw } from './index.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const readSnapshot = (file: string): Snapshot => JSON.parse(readFileSync(`${fixturesDir}${file}`, 'utf8')) as Snapshot;
const awsSmall = readSnapshot('aws-small.json');
const k8sCluster = readSnapshot('k8s-cluster.json');
const mixedDeclared = readSnapshot('mixed-declared.json');

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

interface CorpusCase {
  readonly name: string;
  readonly provider: string;
  readonly type: string;
  readonly allowlist?: RawAllowlist;
  readonly raw: unknown;
  readonly expectRaw: unknown;
  readonly expectRedactions: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}
const cases = corpus.cases as unknown as readonly CorpusCase[];
const containsMarker = (value: unknown): boolean => JSON.stringify(value).includes(corpus.markerPrefix);
const pairs = (redactions: readonly Redaction[]): string[] => redactions.map((r) => `${r.reason} ${r.path}`);

describe('scrubRaw — planted corpus', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, testCase) => {
    const frozen = deepFreeze(structuredClone(testCase.raw));
    const before = JSON.stringify(frozen);
    const options = testCase.allowlist ? { allowlist: mergeAllowlist(DEFAULT_RAW_ALLOWLIST, testCase.allowlist) } : {};
    const result = scrubRaw(frozen, { provider: testCase.provider as ProviderId, type: testCase.type }, options);
    expect(result.raw).toEqual(testCase.expectRaw);
    expect(containsMarker(result.raw)).toBe(false);
    expect(containsMarker(result.redactions)).toBe(false);
    for (const expected of testCase.expectRedactions) expect(pairs(result.redactions)).toContain(`${expected.reason} ${expected.path}`);
    for (const redaction of result.redactions) expect(redaction.rule.length).toBeGreaterThan(0);
    expect(JSON.stringify(frozen)).toBe(before);
  });

  it('the corpus plants at least thirty markers and every one is listed in the raw', () => {
    const planted = cases.flatMap((c) => JSON.stringify(c.raw).match(/cm-planted-\d+/g) ?? []);
    expect(new Set(planted).size).toBeGreaterThanOrEqual(30);
  });
});

describe('scrubRaw — shapes, caps and options', () => {
  const ref = { provider: 'kubernetes' as const, type: 'cm::Cluster' };

  it('leaves null, undefined and empty raw untouched without redactions', () => {
    for (const raw of [null, undefined, {}]) {
      const result = scrubRaw(raw, { provider: 'gcp', type: 'compute.googleapis.com/Instance' });
      expect(result.raw).toBe(raw);
      expect(result.redactions).toEqual([]);
    }
  });

  it('turns non-object raw of an unknown type into null with one redaction', () => {
    for (const raw of ['cm-planted-text', ['a', 'b'], 42, true]) {
      const result = scrubRaw(raw, { provider: 'gcp', type: 'compute.googleapis.com/Instance' });
      expect(result.raw).toBeNull();
      expect(result.redactions).toEqual([{ path: '', reason: 'not_allowlisted', rule: 'allowlist' }]);
    }
  });

  it('keeps non-object raw of a keep-all type when it is not secret-shaped', () => {
    expect(scrubRaw('plain', ref).raw).toBe('plain');
    expect(scrubRaw(['a', 1], ref).raw).toEqual(['a', 1]);
    expect(scrubRaw(7, ref).raw).toBe(7);
    expect(scrubRaw('AKIAIOSFODNN7EXAMPLE', ref)).toEqual({
      raw: REDACTED_MARKER,
      redactions: [{ path: '', reason: 'secret_pattern', rule: 'aws_access_key' }],
    });
  });

  it('caps raw at 32 KB by dropping the largest top-level keys first', () => {
    const raw = { small: 'x', big: 'a'.repeat(40_000), medium: 'b'.repeat(5_000) };
    const result = scrubRaw(raw, ref);
    expect(result.raw).toEqual({ small: 'x', medium: 'b'.repeat(5_000) });
    expect(result.redactions).toEqual([{ path: 'big', reason: 'raw_cap', rule: 'max_raw_bytes' }]);
    expect(new TextEncoder().encode(canonicalJson(result.raw)).length).toBeLessThanOrEqual(MAX_RAW_BYTES);
  });

  it('honours a custom cap and drops keys until the raw fits', () => {
    const raw = { a: 'x'.repeat(60), b: 'y'.repeat(40), c: 'z'.repeat(20), d: 1 };
    const result = scrubRaw(raw, ref, { maxRawBytes: 60 });
    expect(result.raw).toEqual({ c: 'z'.repeat(20), d: 1 });
    expect(pairs(result.redactions)).toEqual(['raw_cap a', 'raw_cap b']);
  });

  it('nulls an oversized non-object raw', () => {
    const result = scrubRaw('s'.repeat(50), ref, { maxRawBytes: 10 });
    expect(result.raw).toBeNull();
    expect(pairs(result.redactions)).toEqual(['raw_cap ']);
    const list = scrubRaw(['s'.repeat(50)], ref, { maxRawBytes: 10 });
    expect(list.raw).toBeNull();
  });

  it('applies caller-supplied sensitive paths to the raw root', () => {
    const raw = { keep: 'yes', drop: 'cm-planted-a', list: [{ x: 1, y: 'cm-planted-b' }, 'cm-planted-c'], deep: { a: { b: 'cm-planted-d' } } };
    const result = scrubRaw(raw, ref, {
      sensitivePaths: [['drop'], ['list', 0, 'y'], ['list', 1], ['deep', 'a', 'b'], ['missing', 'x'], ['keep', 'nested'], [], ['list', 'not-an-index'], ['list', 0, 'missing'], ['deep', 'a', 'missing']],
    });
    expect(result.raw).toEqual({ keep: 'yes', list: [{ x: 1 }, null], deep: { a: {} } });
    expect(pairs(result.redactions)).toEqual(['sensitive_path drop', 'sensitive_path list[0].y', 'sensitive_path list[1]', 'sensitive_path deep.a.b']);
    expect(result.redactions[0]?.rule).toBe('option');
  });

  it('drops malformed Terraform markers without applying anything', () => {
    const result = scrubRaw({ a: 1, sensitive_values: true, sensitive_attributes: 'nope', nested: { b: 2, sensitive_values: 'x' } }, ref);
    expect(result.raw).toEqual({ a: 1, nested: { b: 2 } });
    expect(pairs(result.redactions)).toEqual(['sensitive_path sensitive_values', 'sensitive_path sensitive_attributes', 'sensitive_path nested.sensitive_values']);
  });

  it('redacts environment variable values but keeps their names', () => {
    const raw = {
      Environment: { Variables: { A: 'cm-planted-e', B: 2, C: null, D: { nested: 'cm-planted-f' }, E: ['cm-planted-x', 5, null] } },
      env: [{ name: 'X', value: 'cm-planted-g' }, { name: 'Y' }, 'plain', 4],
      environment: 'not-a-map',
      variables: { unrelated: 'kept' },
    };
    const result = scrubRaw(raw, ref);
    expect(result.raw).toEqual({
      Environment: { Variables: { A: REDACTED_MARKER, B: REDACTED_MARKER, C: null, D: { nested: REDACTED_MARKER }, E: [REDACTED_MARKER, REDACTED_MARKER, null] } },
      env: [{ name: 'X', value: REDACTED_MARKER }, { name: 'Y' }, 'plain', 4],
      environment: 'not-a-map',
      variables: { unrelated: 'kept' },
    });
    expect(pairs(result.redactions)).toEqual([
      'env_value Environment.Variables.A',
      'env_value Environment.Variables.B',
      'env_value Environment.Variables.D.nested',
      'env_value Environment.Variables.E[0]',
      'env_value Environment.Variables.E[1]',
      'env_value env[0].value',
    ]);
  });

  it('drops sensitive-named keys at any depth but keeps containers the allowlist explicitly extends into', () => {
    const allowlist: RawAllowlist = { 'cm::Cluster': { keep: ['secrets[].arn', 'secret_ref.name', 'private_key_id', KEEP_ALL] } };
    const raw = {
      secrets: [{ arn: 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:x', value: 'cm-planted-h', token: 'cm-planted-i' }],
      secret_ref: { name: 'ref', password: 'cm-planted-j' },
      private_key_id: 'kid-1',
      private_key: 'cm-planted-k',
      connection_string_primary: 'cm-planted-l',
      user_data: 'cm-planted-m',
      user_data_base64: 'cm-planted-n',
      custom_data: 'cm-planted-o',
      metadata_startup_script: 'cm-planted-p',
      client_secret: 'cm-planted-q',
      Passwd: 'cm-planted-r',
      AccessToken: 'cm-planted-s',
      tokens: ['cm-planted-t'],
      TokenBucket: { rate: 5 },
      description: 'fine',
    };
    const result = scrubRaw(raw, ref, { allowlist });
    expect(result.raw).toEqual({
      secrets: [{ arn: 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:x' }],
      secret_ref: { name: 'ref' },
      private_key_id: 'kid-1',
      description: 'fine',
    });
    expect(containsMarker(result.raw)).toBe(false);
    expect(pairs(result.redactions)).toContain('sensitive_key secrets[0].token');
    expect(pairs(result.redactions)).toContain('sensitive_key TokenBucket');
    expect(pairs(result.redactions)).toContain('sensitive_key tokens');
    const rules = result.redactions.map((r) => r.rule);
    expect(rules).toContain('user_data');
    expect(rules).toContain('private_key');
    expect(rules).toContain('connection_string');
  });

  it('records the pattern id of every secret-shaped string and the entropy rule for high-entropy values', () => {
    const raw = { pem: '-----BEGIN CERTIFICATE-----\nabc', passphrase: 'Zq9!xK2#pL8@vN4$wR7%tY3^uI6&', ok: 'Zq9!xK2#pL8@vN4$wR7%tY3^uI6&' };
    const result = scrubRaw(raw, ref);
    expect(result.raw).toEqual({ pem: REDACTED_MARKER, passphrase: REDACTED_MARKER, ok: 'Zq9!xK2#pL8@vN4$wR7%tY3^uI6&' });
    expect(result.redactions).toEqual([
      { path: 'pem', reason: 'secret_pattern', rule: 'pem_block' },
      { path: 'passphrase', reason: 'high_entropy', rule: 'entropy' },
    ]);
  });
});

describe('scrub (snapshot)', () => {
  it('passes the model fixtures through unchanged', async () => {
    for (const snapshot of [awsSmall, k8sCluster]) {
      const result = await scrub(snapshot);
      expect(result.snapshot).toBe(snapshot);
      expect(result.redactions).toEqual([]);
    }
  });

  it('drops raw of unregistered types in the declared fixture and re-derives hashes and the snapshot id', async () => {
    const frozen = deepFreeze(structuredClone(mixedDeclared));
    const before = JSON.stringify(frozen);
    const result = await scrub(frozen);
    expect(result.snapshot).not.toBe(frozen);
    expect(result.snapshot.id).not.toBe(frozen.id);
    expect(result.snapshot.id).toBe(await contentHash(result.snapshot));
    expect(result.snapshot.stats).toEqual(frozen.stats);
    expect(result.snapshot.relationships).toBe(frozen.relationships);
    const dropped = result.snapshot.resources.filter((r) => ['gcp', 'azure', 'terraform'].includes(r.provider));
    expect(dropped).toHaveLength(3);
    for (const resource of dropped) {
      expect(resource.raw).toEqual({});
      expect(resource.rawHash).toBe(await rawHash({}));
    }
    const kept = result.snapshot.resources.filter((r) => r.provider === 'aws');
    for (const resource of kept) expect(resource).toBe(frozen.resources.find((r) => r.id === resource.id));
    expect(new Set(result.redactions.map((r) => r.resourceId)).size).toBe(3);
    expect(JSON.stringify(frozen)).toBe(before);
  });

  it('removes every planted marker from a snapshot and reports where', async () => {
    const plantedRaw = Object.fromEntries(cases.filter((c) => !c.allowlist).map((c) => [c.type, c.raw]));
    const resources = awsSmall.resources.map((r) =>
      r.type in plantedRaw ? { ...r, raw: plantedRaw[r.type], tags: { ...r.tags, secret_tag: 'cm-planted-Zq9!xK2#pL8@vN4$wR7%tY3^' } } : r,
    );
    const snapshot: Snapshot = deepFreeze({ ...awsSmall, resources });
    const result = await scrub(snapshot);
    expect(JSON.stringify(result.snapshot)).not.toContain(corpus.markerPrefix);
    expect(result.redactions.length).toBeGreaterThan(0);
    for (const redaction of result.redactions) {
      expect(typeof redaction.resourceId).toBe('string');
      expect(['raw', 'tags']).toContain(redaction.field);
    }
    expect(result.snapshot.id).toBe(await contentHash(result.snapshot));
    const reasons = new Set<RedactionReason>(result.redactions.map((r) => r.reason));
    expect(reasons.has('sensitive_key')).toBe(true);
    expect(reasons.has('not_allowlisted')).toBe(true);
  });

  it('exports the raw cap constant of the contract', () => {
    expect(MAX_RAW_BYTES).toBe(32 * 1024);
  });
});
