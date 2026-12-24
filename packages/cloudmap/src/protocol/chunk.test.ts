// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Resource } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import {
  DEFAULT_CHUNK_LIMITS,
  DEFAULT_MAX_INFLATED_BYTES,
  MAX_CHUNK_BYTES,
  MAX_CHUNK_RESOURCES,
  MAX_COMPRESSED_CHUNK_BYTES,
  assertChunkLimits,
  chunkEnvelope,
  chunkHeaders,
  gunzip,
  gzip,
  isGzip,
  mergeChunks,
} from './chunk.js';
import { buildEnvelope, controlHeaders, encodeControlMessage, parseEnvelope, serializeEnvelope } from './envelope.js';
import type { Envelope } from './envelope.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const awsSmall = JSON.parse(readFileSync(`${fixturesDir}aws-small.json`, 'utf8')) as Snapshot;
const AGENT = 'aaaa-bbbb-cccc-dddd-eeee-ffff-gggg-hhhh';
const PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const agent = { id: AGENT, version: '0.1.0', publicKey: PUB, engineVersion: '0.1.0' };

const envelope = (): Envelope => buildEnvelope({ snapshot: awsSmall, agent, seq: 2 });

/** Clones the first fixture resource `n` times with distinct ids (`raw` padded to `rawBytes`). */
const manyResources = (n: number, rawBytes = 0): Resource[] => {
  const [first] = awsSmall.resources;
  if (!first) throw new Error('fixture has no resource');
  const pad = 'x'.repeat(rawBytes);
  const letters = (i: number): string => Array.from(i.toString(26).padStart(6, '0'), (c) => String.fromCharCode(97 + Number.parseInt(c, 26))).join('');
  return Array.from({ length: n }, (_, i) => ({
    ...first,
    id: `${letters(i)}${first.id.slice(6)}`,
    raw: rawBytes > 0 ? { pad } : first.raw,
  }));
};

describe('limits', () => {
  it('freezes the normative caps', () => {
    expect(MAX_CHUNK_BYTES).toBe(8 * 1024 * 1024);
    expect(MAX_CHUNK_RESOURCES).toBe(20_000);
    expect(MAX_COMPRESSED_CHUNK_BYTES).toBe(10 * 1024 * 1024);
    expect(DEFAULT_MAX_INFLATED_BYTES).toBe(64 * 1024 * 1024);
  });
});

describe('chunkEnvelope', () => {
  it('returns one chunk for a small envelope, with 0/1 positioning and identical bytes to serializeEnvelope', () => {
    const e = envelope();
    const chunks = chunkEnvelope(e);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ index: 0, total: 1, envelope: e });
    expect(Array.from(chunks[0]?.bytes ?? [])).toEqual(Array.from(serializeEnvelope(e)));
  });

  it('never mutates its input', () => {
    const e = envelope();
    const before = JSON.stringify(e);
    chunkEnvelope({ ...e, resources: manyResources(50) }, { maxResources: 7, maxBytes: MAX_CHUNK_BYTES });
    expect(JSON.stringify(e)).toBe(before);
  });

  it('splits at the resource cap and every chunk repeats the envelope head', () => {
    const e: Envelope = { ...envelope(), resources: manyResources(45), relationships: [], deleted: [{ id: 'a'.repeat(26) }] };
    const chunks = chunkEnvelope(e, { maxResources: 20, maxBytes: MAX_CHUNK_BYTES });
    expect(chunks.map((c) => c.envelope.resources.length)).toEqual([20, 20, 5]);
    expect(chunks.map((c) => [c.index, c.total])).toEqual([[0, 3], [1, 3], [2, 3]]);
    for (const c of chunks) {
      expect(c.envelope.agent).toEqual(e.agent);
      expect(c.envelope.scope).toEqual(e.scope);
      expect(c.envelope.seq).toBe(e.seq);
      expect(c.envelope.stats).toEqual(e.stats);
      expect(c.envelope.coverage).toEqual(e.coverage);
      expect(c.envelope.resources.length).toBeLessThanOrEqual(20);
    }
    expect(chunks.flatMap((c) => c.envelope.deleted)).toEqual(e.deleted);
  });

  it('splits at the byte cap and every chunk body stays within it', () => {
    const e: Envelope = { ...envelope(), resources: manyResources(12, 20_000), relationships: [] };
    const maxBytes = 64 * 1024;
    const chunks = chunkEnvelope(e, { maxBytes, maxResources: MAX_CHUNK_RESOURCES });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.bytes.byteLength).toBeLessThanOrEqual(maxBytes);
    expect(chunks.flatMap((c) => c.envelope.resources.map((r) => r.id))).toEqual(e.resources.map((r) => r.id));
  });

  it('honours the real 20k resources / 8 MB defaults', () => {
    const e: Envelope = { ...envelope(), resources: manyResources(20_001), relationships: [] };
    const chunks = chunkEnvelope(e, { ...DEFAULT_CHUNK_LIMITS, maxBytes: 64 * 1024 * 1024 });
    expect(chunks.map((c) => c.envelope.resources.length)).toEqual([20_000, 1]);
    const big: Envelope = { ...envelope(), resources: manyResources(3, 3 * 1024 * 1024), relationships: [] };
    const bigChunks = chunkEnvelope(big);
    expect(bigChunks).toHaveLength(2);
    for (const c of bigChunks) expect(c.bytes.byteLength).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
  });

  it('refuses a single item larger than the byte cap', () => {
    const e: Envelope = { ...envelope(), resources: manyResources(1, 100_000), relationships: [] };
    expect(() => chunkEnvelope(e, { maxBytes: 64 * 1024, maxResources: 10 })).toThrow(expect.objectContaining({ code: 'E_CHUNK_ITEM_TOO_LARGE' }));
  });

  it('never compresses a control message (the chunker is for envelopes only)', () => {
    const bytes = encodeControlMessage({ agent: { id: AGENT }, scope: { externalId: 'c' } });
    expect(isGzip(bytes)).toBe(false);
    const headers = controlHeaders({ agent: AGENT, scope: 'c', seq: 1, kind: 'rotate-key', publicKey: PUB, publicKeyNew: PUB });
    expect(headers.chunk).toEqual({ index: 0, total: 1 });
  });
});

describe('mergeChunks / assertChunkLimits', () => {
  it('reassembles chunks into the original envelope', () => {
    const e: Envelope = { ...envelope(), resources: manyResources(45), deleted: [{ id: 'b'.repeat(26) }] };
    const chunks = chunkEnvelope(e, { maxResources: 10, maxBytes: MAX_CHUNK_BYTES });
    const merged = mergeChunks(chunks.map((c) => parseEnvelope(c.bytes)));
    expect(merged).toEqual(e);
  });

  it('rejects chunks whose head differs or that belong to another seq', () => {
    const e: Envelope = { ...envelope(), resources: manyResources(30) };
    const chunks = chunkEnvelope(e, { maxResources: 10, maxBytes: MAX_CHUNK_BYTES }).map((c) => c.envelope);
    const [first, second, third] = chunks;
    if (!first || !second || !third) throw new Error('expected 3 chunks');
    expect(() => mergeChunks([first, { ...second, seq: 99 }, third])).toThrow(expect.objectContaining({ code: 'E_CHUNK_MISMATCH' }));
    expect(() => mergeChunks([])).toThrow(expect.objectContaining({ code: 'E_CHUNK_MISMATCH' }));
  });

  it('assertChunkLimits re-checks a received chunk (worker side)', () => {
    expect(() => assertChunkLimits(envelope())).not.toThrow();
    const tooMany: Envelope = { ...envelope(), resources: manyResources(11) };
    expect(() => assertChunkLimits(tooMany, { maxResources: 10, maxBytes: MAX_CHUNK_BYTES })).toThrow(expect.objectContaining({ code: 'E_CHUNK_TOO_MANY_RESOURCES' }));
    const tooBig: Envelope = { ...envelope(), resources: manyResources(2, 40_000) };
    expect(() => assertChunkLimits(tooBig, { maxResources: 10, maxBytes: 64 * 1024 })).toThrow(expect.objectContaining({ code: 'E_CHUNK_TOO_LARGE' }));
  });

  it('chunkHeaders stamps the position onto the base headers', () => {
    const [c] = chunkEnvelope(envelope());
    if (!c) throw new Error('no chunk');
    const h = chunkHeaders({ agent: AGENT, scope: 's', seq: 2, kind: 'snapshot', publicKey: PUB }, c);
    expect(h).toEqual({ agent: AGENT, scope: 's', seq: 2, chunk: { index: 0, total: 1 }, kind: 'snapshot', publicKey: PUB });
  });
});

describe('gzip / gunzip', () => {
  it('round-trips bytes and flags the gzip magic', async () => {
    const plain = serializeEnvelope(envelope());
    const packed = await gzip(plain);
    expect(isGzip(packed)).toBe(true);
    expect(isGzip(plain)).toBe(false);
    expect(packed.byteLength).toBeLessThan(plain.byteLength);
    expect(Array.from(await gunzip(packed))).toEqual(Array.from(plain));
  });

  it('bounds inflation with E_INFLATED_TOO_LARGE (a gzip bomb never fully inflates)', async () => {
    const zeros = new Uint8Array(512 * 1024);
    const packed = await gzip(zeros);
    expect(packed.byteLength).toBeLessThan(4096);
    await expect(gunzip(packed, { maxOutputBytes: 64 * 1024 })).rejects.toMatchObject({ code: 'E_INFLATED_TOO_LARGE' });
    expect((await gunzip(packed, { maxOutputBytes: zeros.byteLength })).byteLength).toBe(zeros.byteLength);
  });

  it('rejects bytes that are not gzip', async () => {
    await expect(gunzip(new TextEncoder().encode('{"plain":true}'))).rejects.toMatchObject({ code: 'E_NOT_GZIP' });
    const corrupt = Uint8Array.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0xff, 0xff, 0xff]);
    await expect(gunzip(corrupt)).rejects.toMatchObject({ code: 'E_GUNZIP_FAILED' });
  });
});

describe('gzip / gunzip without Compression Streams (node:zlib fallback)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('falls back to node:zlib behind the runtime check and keeps the same error codes', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
    const plain = serializeEnvelope(envelope());
    const packed = await gzip(plain);
    expect(isGzip(packed)).toBe(true);
    expect(Array.from(await gunzip(packed))).toEqual(Array.from(plain));
    const zeros = await gzip(new Uint8Array(256 * 1024));
    await expect(gunzip(zeros, { maxOutputBytes: 1024 })).rejects.toMatchObject({ code: 'E_INFLATED_TOO_LARGE' });
    const corrupt = Uint8Array.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0xff, 0xff, 0xff]);
    await expect(gunzip(corrupt)).rejects.toMatchObject({ code: 'E_GUNZIP_FAILED' });
  });
});
