// SPDX-License-Identifier: MIT
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CloudmapError } from '../errors.js';
import { buildUrn, contentHash, parseUrn, resourceId, typeKeyOf } from './ids.js';
import type { Snapshot } from './snapshot.js';
import { MAX_LISTED_ISSUES, SnapshotSchema, computeStats, safeValidateSnapshot, validateSnapshot, verifySnapshotId } from './snapshot.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

interface IdVector {
  readonly name: string;
  readonly provider: 'aws' | 'azure' | 'gcp' | 'kubernetes' | 'terraform';
  readonly type: string;
  readonly typeKey: string;
  readonly account: string;
  readonly nativeId: string;
  readonly id: string;
  readonly urn: string;
  readonly alsoListedAs?: readonly string[];
}
interface IdVectors {
  readonly vectors: readonly IdVector[];
}

const vectors = (readJson(`${fixturesDir}ids.json`) as IdVectors).vectors;
const snapshotFiles = readdirSync(`${fixturesDir}snapshots`).filter((f) => f.endsWith('.json'));
const snapshots = snapshotFiles.map((file) => ({ file, data: readJson(`${fixturesDir}snapshots/${file}`) }));

describe('identity vectors (fixtures/ids.json)', () => {
  it('ships an AWS ARN, a Kubernetes uid and a Terraform address vector', () => {
    expect(vectors.map((v) => v.provider).sort()).toEqual(['aws', 'kubernetes', 'terraform']);
  });

  it.each(vectors)('$name: resourceId reproduces the published id', async (v) => {
    expect(typeKeyOf(v.provider, v.type)).toBe(v.typeKey);
    expect(await resourceId(v.provider, v.typeKey, v.account, v.nativeId)).toBe(v.id);
  });

  it.each(vectors)('$name: the published urn parses back to its parts', (v) => {
    const parts = parseUrn(v.urn);
    expect(parts).toBeDefined();
    expect(parts?.provider).toBe(v.provider);
    expect(parts?.account).toBe(v.account);
    expect(buildUrn(parts!)).toBe(v.urn);
  });

  it('a Kubernetes object listed through several apiVersions keeps one id', async () => {
    const k8s = vectors.find((v) => v.provider === 'kubernetes');
    expect(k8s?.alsoListedAs?.length).toBeGreaterThan(0);
    for (const type of k8s?.alsoListedAs ?? []) {
      expect(typeKeyOf('kubernetes', type)).toBe(k8s?.typeKey);
      expect(await resourceId('kubernetes', typeKeyOf('kubernetes', type), k8s!.account, k8s!.nativeId)).toBe(k8s?.id);
    }
  });

  it('an aliased Terraform aws_instance hashes exactly like the live EC2 instance', async () => {
    const aws = vectors.find((v) => v.provider === 'aws')!;
    // The importer resolves aws_instance → AWS::EC2::Instance, providerId aws, account from the ARN.
    expect(await resourceId('aws', 'AWS::EC2::Instance', aws.account, aws.nativeId)).toBe(aws.id);
  });

  it('an unaliased terraform row hashes providerId terraform', async () => {
    const tf = vectors.find((v) => v.provider === 'terraform')!;
    expect(tf.typeKey.startsWith('terraform:')).toBe(true);
    expect(await resourceId('terraform', tf.typeKey, tf.account, tf.nativeId)).toBe(tf.id);
    expect(await resourceId('aws', tf.typeKey, tf.account, tf.nativeId)).not.toBe(tf.id);
  });
});

describe('snapshot fixtures (fixtures/snapshots/*.json)', () => {
  it('has the three hand-written estates', () => {
    expect(snapshotFiles.length).toBeGreaterThanOrEqual(3);
    const kinds = snapshots.map(({ data }) => (data as Snapshot).kind);
    expect(kinds).toContain('live');
    expect(kinds).toContain('declared');
  });

  it.each(snapshots)('$file validates and round-trips through SnapshotSchema', ({ data }) => {
    const parsed = validateSnapshot(data);
    expect(parsed).toEqual(data);
    expect(SnapshotSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(data);
  });

  it.each(snapshots)('$file: id is the contentHash and stats match the rows', async ({ data }) => {
    const snapshot = validateSnapshot(data);
    expect(await verifySnapshotId(snapshot)).toBe(true);
    expect(snapshot.stats).toEqual(computeStats(snapshot.resources, snapshot.relationships));
  });

  it.each(snapshots)('$file: every resource id matches the identity recipe and urn format', async ({ data }) => {
    const snapshot = validateSnapshot(data);
    for (const r of snapshot.resources) {
      expect(await resourceId(r.provider, typeKeyOf(r.provider, r.type), r.scope.account, r.nativeId)).toBe(r.id);
      expect(parseUrn(r.urn)).toMatchObject({ provider: r.provider, account: r.scope.account, type: r.type });
      expect(r.parentId === null || snapshot.resources.some((p) => p.id === r.parentId)).toBe(true);
    }
    for (const rel of snapshot.relationships) {
      expect(rel.key).toBe(`${rel.type}|${rel.from}|${rel.to}`);
    }
  });
});

describe('contentHash', () => {
  const base = (): Snapshot => validateSnapshot(snapshots[0]!.data);

  it('is a 64-char hex digest', async () => {
    expect(await contentHash(base())).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores provenance, timestamps, coverage and stats', async () => {
    const a = base();
    const fresh: Snapshot = {
      ...a,
      takenAt: '2031-01-01T00:00:00.000Z',
      coverage: [],
      stats: { resources: 0, relationships: 0, byKind: {} },
      resources: a.resources.map((r) => ({
        ...r,
        provenance: { ...r.provenance, observedAt: '2031-01-01T00:00:00.000Z', firstSeenAt: '2020-01-01T00:00:00.000Z', lastSeenAt: '2031-01-01T00:00:00.000Z' },
      })),
      relationships: a.relationships.map((rel) => ({ ...rel, provenance: { observedAt: '2031-01-01T00:00:00.000Z' } })),
    };
    expect(await contentHash(fresh)).toBe(await contentHash(a));
  });

  it('is independent of row order', async () => {
    const a = base();
    const shuffled = { resources: [...a.resources].reverse(), relationships: [...a.relationships].reverse() };
    expect(await contentHash(shuffled)).toBe(await contentHash(a));
  });

  it('changes when one raw payload, tag, state or relationship changes', async () => {
    const a = base();
    const first = a.resources[0]!;
    const withRaw = { ...a, resources: [{ ...first, rawHash: 'f'.repeat(64) }, ...a.resources.slice(1)] };
    const withTag = { ...a, resources: [{ ...first, tags: { ...first.tags, changed: 'yes' } }, ...a.resources.slice(1)] };
    const withRel = { ...a, relationships: a.relationships.slice(1) };
    const h = await contentHash(a);
    expect(await contentHash(withRaw)).not.toBe(h);
    expect(await contentHash(withTag)).not.toBe(h);
    expect(await contentHash(withRel)).not.toBe(h);
    expect(a.resources[0]).toBe(first); // inputs untouched
  });
});

describe('validateSnapshot', () => {
  it('throws a CloudmapError with a stable code on invalid input', () => {
    expect(() => validateSnapshot({ schema: 'cloudmap.snapshot/v2' })).toThrowError(CloudmapError);
    try {
      validateSnapshot(null);
    } catch (error) {
      expect(error).toBeInstanceOf(CloudmapError);
      expect((error as CloudmapError).code).toBe('E_SNAPSHOT_INVALID');
    }
  });

  it('safeValidateSnapshot reports issues with paths instead of throwing', () => {
    const result = safeValidateSnapshot({ ...(snapshots[0]!.data as Snapshot), kind: 'nope' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === 'kind')).toBe(true);
    }
  });

  it('lists the first problems only of a snapshot with hundreds of thousands of them', () => {
    const snapshot = snapshots[0]!.data as Snapshot;
    const problemsOf = (lists: Readonly<Record<string, unknown>>): number => {
      const result = safeValidateSnapshot({ ...snapshot, ...lists });
      return result.ok ? 0 : result.issues.length;
    };
    const network = { privateIps: [], publicIps: [], dnsNames: [], ports: Array(300_000).fill(-1) };
    expect(problemsOf({ relationships: Array(300_000).fill(0) })).toBe(MAX_LISTED_ISSUES);
    expect(problemsOf({ resources: [{ ...snapshot.resources[0], network }] })).toBe(MAX_LISTED_ISSUES);
  });

  it('accepts a resource whose raw is not scrubbed yet, however large', () => {
    const snapshot = snapshots[0]!.data as Snapshot;
    const raw = { Rules: Array(30_000).fill('0.0.0.0/0') };
    expect(safeValidateSnapshot({ ...snapshot, resources: [{ ...snapshot.resources[0], raw }] }).ok).toBe(true);
  });

  it('says how many problems its message leaves out, a minimum when the list is full', () => {
    const snapshot = snapshots[0]!.data as Snapshot;
    const messageOf = (count: number): string => {
      try {
        return validateSnapshot({ ...snapshot, relationships: Array(count).fill(0) }).id;
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(messageOf(5)).toMatch(/received number$/);
    expect(messageOf(7)).toMatch(/ \(\+2 more\)$/);
    expect(messageOf(300_000)).toMatch(/ \(\+995 or more\)$/);
  });

  it('accepts a coverage row with `error` (never `message`)', () => {
    const s = snapshots[0]!.data as Snapshot;
    const denied = { provider: 'aws', region: 'eu-west-1', service: 'ec2', status: 'denied', error: 'AccessDenied' };
    expect(safeValidateSnapshot({ ...s, coverage: [denied] }).ok).toBe(true);
    expect(safeValidateSnapshot({ ...s, coverage: [{ ...denied, status: 'bogus' }] }).ok).toBe(false);
  });

  it('rejects malformed resource ids and relationship confidences', () => {
    const s = snapshots[0]!.data as Snapshot;
    const bad = { ...s, resources: [{ ...s.resources[0]!, id: 'UPPERCASE-not-base32-at-all' }] };
    expect(safeValidateSnapshot(bad).ok).toBe(false);
    const badRel = { ...s, relationships: [{ ...s.relationships[0]!, confidence: 'guess' }] };
    expect(safeValidateSnapshot(badRel).ok).toBe(false);
  });
});
