// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../model/ids.js';
import { HelloSchema, RotateKeySchema, checkEnvelopeHeaders, controlHeaders, decodeControlMessage, headersFromWire, headersToWire, isControlKind, parseEnvelope } from './envelope.js';
import type { SignedHeaders } from './envelope.js';
import { gunzip, isGzip } from './chunk.js';
import { FINGERPRINT_PATTERN, displayFingerprint, fingerprint } from './fingerprint.js';
import { PROTOCOL_JSON_SCHEMA_FILE, buildProtocolJsonSchema, renderProtocolJsonSchema } from './schema.js';
import {
  PROTOCOL_DOMAIN,
  base64Decode,
  base64Encode,
  buildPreimage,
  canonicalHeaders,
  exportPrivateKeySeed,
  exportPublicKey,
  generateKeyPair,
  importPrivateKeySeed,
  importPublicKey,
  publicKeyFromPrivate,
  sign,
  signRotation,
} from './sign.js';
import { verify, verifyDetailed, verifyRotation } from './verify.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/protocol/', import.meta.url));
const schemaPath = fileURLToPath(new URL(`../../schema/${PROTOCOL_JSON_SCHEMA_FILE}`, import.meta.url));

/** RFC 8032 §7.1 TEST 1 seed / public key (the one Ed25519 vector every implementation agrees on). */
const RFC8032_SEED_HEX = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const RFC8032_PUBLIC_HEX = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/.{2}/g) ?? [], (h) => Number.parseInt(h, 16));

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

interface VectorKey {
  readonly seed: string;
  readonly publicKey: string;
  readonly fingerprint: string;
}
interface VectorBody {
  readonly encoding: 'utf8' | 'base64';
  readonly value: string;
}
interface Vector {
  readonly name: string;
  readonly key: string;
  readonly keyNew?: string;
  readonly sourceId: string;
  readonly headers: SignedHeaders;
  readonly body: VectorBody;
  readonly preimageSha256: string;
  readonly signature: string;
  readonly signatureNew?: string;
}
interface Negative {
  readonly name: string;
  readonly vector: string;
  readonly patch: {
    readonly sourceId?: string;
    readonly headers?: Partial<SignedHeaders>;
    readonly body?: VectorBody;
    /** Header fields removed from the vector (JSON cannot express `undefined`). */
    readonly drop?: readonly (keyof SignedHeaders)[];
  };
}
interface VectorsFile {
  readonly schema: string;
  readonly keys: Readonly<Record<string, VectorKey>>;
  readonly vectors: readonly Vector[];
  readonly negatives: readonly Negative[];
}

const vectorsFile = JSON.parse(readFileSync(`${fixturesDir}vectors.json`, 'utf8')) as VectorsFile;
const bodyBytes = (body: VectorBody): Uint8Array => (body.encoding === 'utf8' ? text(body.value) : base64Decode(body.value));
const vectorByName = (name: string): Vector => {
  const found = vectorsFile.vectors.find((v) => v.name === name);
  if (!found) throw new Error(`missing vector ${name}`);
  return found;
};

const makeAgent = async () => {
  const pair = await generateKeyPair();
  const publicKey = await exportPublicKey(pair.publicKey);
  return { pair, publicKey, agent: await fingerprint(publicKey) };
};

const baseHeaders = (agent: string, publicKey: string, over: Partial<SignedHeaders> = {}): SignedHeaders => ({
  agent,
  scope: '123456789012',
  seq: 7,
  chunk: { index: 0, total: 1 },
  kind: 'snapshot',
  publicKey,
  ...over,
});

describe('preimage', () => {
  it('canonical(headers) joins the six values with \\n then \\n + Public-Key-New (empty when absent)', () => {
    const headers = baseHeaders('AGENT', 'PUB', { seq: 12, chunk: { index: 2, total: 5 }, kind: 'delta' });
    expect(canonicalHeaders(headers)).toBe('AGENT\n123456789012\n12\n2/5\ndelta\nPUB\n');
    expect(canonicalHeaders({ ...headers, publicKeyNew: 'NEW' })).toBe('AGENT\n123456789012\n12\n2/5\ndelta\nPUB\nNEW');
  });

  it('preimage = domain + \\n + sourceId + \\n + canonical(headers) + \\n + bodyBytes, byte-exact', () => {
    const headers = baseHeaders('A', 'P');
    const pre = buildPreimage({ sourceId: 'src-1', headers, bodyBytes: Uint8Array.from([0x1f, 0x8b, 0x00]) });
    const expected = new Uint8Array([...text(`${PROTOCOL_DOMAIN}\nsrc-1\n${canonicalHeaders(headers)}\n`), 0x1f, 0x8b, 0x00]);
    expect(PROTOCOL_DOMAIN).toBe('cloudmap.snapshot/v1');
    expect(Array.from(pre)).toEqual(Array.from(expected));
  });
});

describe('keys', () => {
  it('imports an RFC 8032 seed and derives the published public key', async () => {
    const priv = await importPrivateKeySeed(base64Encode(hexToBytes(RFC8032_SEED_HEX)));
    expect(await publicKeyFromPrivate(priv)).toBe(base64Encode(hexToBytes(RFC8032_PUBLIC_HEX)));
    expect(await exportPrivateKeySeed(priv)).toBe(base64Encode(hexToBytes(RFC8032_SEED_HEX)));
  });

  it('round-trips a generated key pair through raw base64', async () => {
    const { pair, publicKey } = await makeAgent();
    expect(base64Decode(publicKey)).toHaveLength(32);
    const imported = await importPublicKey(publicKey);
    expect(await exportPublicKey(imported)).toBe(publicKey);
    expect(await publicKeyFromPrivate(pair.privateKey)).toBe(publicKey);
  });

  it('rejects a public key that is not 32 raw bytes', async () => {
    await expect(importPublicKey(base64Encode(new Uint8Array(31)))).rejects.toMatchObject({ code: 'E_BAD_KEY' });
    await expect(importPublicKey('not base64!!')).rejects.toMatchObject({ code: 'E_BAD_KEY' });
  });
});

describe('sign / verify', () => {
  it('round-trips and returns an ed25519:<base64> signature', async () => {
    const { pair, publicKey, agent } = await makeAgent();
    const input = { sourceId: 'src', headers: baseHeaders(agent, publicKey), bodyBytes: text('{"a":1}') };
    const sig = await sign(input, pair.privateKey);
    expect(sig).toMatch(/^ed25519:[A-Za-z0-9+/]+=*$/);
    expect(base64Decode(sig.slice('ed25519:'.length))).toHaveLength(64);
    expect(await verify(input, sig, publicKey)).toBe(true);
    expect(await verifyDetailed(input, sig, publicKey)).toEqual({ ok: true });
  });

  it('is deterministic (Ed25519) so a re-sent chunk carries identical bytes and signature', async () => {
    const { pair, publicKey, agent } = await makeAgent();
    const input = { sourceId: 'src', headers: baseHeaders(agent, publicKey), bodyBytes: text('x') };
    expect(await sign(input, pair.privateKey)).toBe(await sign(input, pair.privateKey));
  });

  const tamperCases: ReadonlyArray<readonly [string, Partial<SignedHeaders>]> = [
    ['agent', { agent: 'aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa' }],
    ['scope', { scope: '999999999999' }],
    ['seq', { seq: 8 }],
    ['chunk', { chunk: { index: 0, total: 2 } }],
    ['kind', { kind: 'delta' }],
    ['publicKeyNew', { publicKeyNew: 'QUJD' }],
  ];

  it.each(tamperCases)('fails when the %s header is tampered', async (_name, patch) => {
    const { pair, publicKey, agent } = await makeAgent();
    const headers = baseHeaders(agent, publicKey);
    const input = { sourceId: 'src', headers, bodyBytes: text('body') };
    const sig = await sign(input, pair.privateKey);
    const tampered = { ...input, headers: { ...headers, ...patch } };
    expect(await verify(tampered, sig, publicKey)).toBe(false);
  });

  it('fails when the Public-Key header is swapped for another valid key', async () => {
    const a = await makeAgent();
    const b = await makeAgent();
    const input = { sourceId: 'src', headers: baseHeaders(a.agent, a.publicKey), bodyBytes: text('body') };
    const sig = await sign(input, a.pair.privateKey);
    const swapped = { ...input, headers: { ...input.headers, publicKey: b.publicKey } };
    expect(await verify(swapped, sig, a.publicKey)).toBe(false); // header ≠ presented key
    expect(await verify(swapped, sig, b.publicKey)).toBe(false); // agent id ≠ fingerprint(b)
    expect(await verifyDetailed(swapped, sig, b.publicKey)).toEqual({ ok: false, reason: 'AGENT_ID_MISMATCH' });
  });

  it('fails when the body or the sourceId changes', async () => {
    const { pair, publicKey, agent } = await makeAgent();
    const input = { sourceId: 'src', headers: baseHeaders(agent, publicKey), bodyBytes: text('body') };
    const sig = await sign(input, pair.privateKey);
    expect(await verify({ ...input, bodyBytes: text('bodY') }, sig, publicKey)).toBe(false);
    expect(await verify({ ...input, sourceId: 'other' }, sig, publicKey)).toBe(false);
    expect(await verifyDetailed({ ...input, sourceId: 'other' }, sig, publicKey)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it('reports malformed signatures without throwing', async () => {
    const { publicKey, agent } = await makeAgent();
    const input = { sourceId: 'src', headers: baseHeaders(agent, publicKey), bodyBytes: text('body') };
    expect(await verifyDetailed(input, 'rsa:AAAA', publicKey)).toEqual({ ok: false, reason: 'MALFORMED_SIGNATURE' });
    expect(await verifyDetailed(input, 'ed25519:AAAA', publicKey)).toEqual({ ok: false, reason: 'MALFORMED_SIGNATURE' });
    expect(await verify(input, '', publicKey)).toBe(false);
  });

  it('reports KEY_MISMATCH when the header key is not the pinned key (checked before any cryptography)', async () => {
    const a = await makeAgent();
    const b = await makeAgent();
    const input = { sourceId: 'src', headers: baseHeaders(a.agent, a.publicKey), bodyBytes: text('body') };
    const sig = await sign(input, a.pair.privateKey);
    expect(await verifyDetailed(input, sig, b.publicKey)).toEqual({ ok: false, reason: 'KEY_MISMATCH' });
  });
});

describe('rotate-key', () => {
  it('verifies the same preimage under both keys and rejects a rotation missing either key', async () => {
    const pinned = await makeAgent();
    const next = await makeAgent();
    const headers = controlHeaders({ agent: pinned.agent, scope: 'c-1', seq: 3, kind: 'rotate-key', publicKey: pinned.publicKey, publicKeyNew: next.publicKey });
    const bodyBytes = text(JSON.stringify({ agent: { id: pinned.agent }, scope: { externalId: 'c-1' } }));
    const input = { sourceId: 'src', headers, bodyBytes };
    const sigs = await signRotation(input, pinned.pair.privateKey, next.pair.privateKey);
    expect(await verify(input, sigs.signature, pinned.publicKey)).toBe(true);
    expect(await verifyRotation(input, sigs, pinned.publicKey)).toBe(true);
    // the new key alone cannot pass as the pinned signature, and vice versa
    expect(await verifyRotation(input, { signature: sigs.signatureNew, signatureNew: sigs.signature }, pinned.publicKey)).toBe(false);
    // dropping Public-Key-New breaks both signatures
    const { publicKeyNew: _dropped, ...withoutNew } = headers;
    expect(await verify({ ...input, headers: withoutNew }, sigs.signature, pinned.publicKey)).toBe(false);
    expect(await verifyRotation({ ...input, headers: withoutNew }, sigs, pinned.publicKey)).toBe(false);
    // a rotation on a non-rotate-key message is refused
    expect(await verifyRotation({ ...input, headers: { ...headers, kind: 'heartbeat' } }, sigs, pinned.publicKey)).toBe(false);
  });
});

describe('fingerprint', () => {
  it('golden: SHA-256 of the raw key as lower-case base32 in 8 groups of 4', async () => {
    const fp = await fingerprint(hexToBytes(RFC8032_PUBLIC_HEX));
    expect(fp).toMatch(FINGERPRINT_PATTERN);
    expect(fp).toBe('eh7d-dx5b-ksrg-cytl-7bka-i36s-e4nx-x3kl');
    expect(await fingerprint(base64Encode(hexToBytes(RFC8032_PUBLIC_HEX)))).toBe(fp);
    expect(displayFingerprint(fp)).toBe('EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL');
  });

  it('is the first 32 base32 characters of the digest, grouped', async () => {
    const raw = hexToBytes(RFC8032_PUBLIC_HEX);
    const fp = await fingerprint(raw);
    expect(fp.replaceAll('-', '')).toHaveLength(32);
    expect(fp.split('-')).toHaveLength(8);
  });
});

describe('fixtures/protocol/vectors.json', () => {
  it('declares the schema and at least a hello, a gzip snapshot chunk and a rotate-key vector', () => {
    expect(vectorsFile.schema).toBe('cloudmap.snapshot/v1');
    const kinds = vectorsFile.vectors.map((v) => v.headers.kind);
    expect(kinds).toContain('hello');
    expect(kinds).toContain('snapshot');
    expect(kinds).toContain('rotate-key');
    expect(kinds).toContain('heartbeat');
  });

  it.each(Object.entries(vectorsFile.keys))('key %s: seed derives the public key and the fingerprint', async (_name, key) => {
    const priv = await importPrivateKeySeed(key.seed);
    expect(await publicKeyFromPrivate(priv)).toBe(key.publicKey);
    expect(await fingerprint(key.publicKey)).toBe(key.fingerprint);
  });

  it.each(vectorsFile.vectors)('$name: preimage digest, signature and verification reproduce', async (v) => {
    const key = vectorsFile.keys[v.key];
    if (!key) throw new Error(`unknown key ${v.key}`);
    const input = { sourceId: v.sourceId, headers: v.headers, bodyBytes: bodyBytes(v.body) };
    expect(v.headers.agent).toBe(key.fingerprint);
    expect(v.headers.publicKey).toBe(key.publicKey);
    expect(await sha256Hex(buildPreimage(input))).toBe(v.preimageSha256);
    expect(await sign(input, await importPrivateKeySeed(key.seed))).toBe(v.signature);
    expect(await verify(input, v.signature, key.publicKey)).toBe(true);
    if (v.keyNew !== undefined) {
      const keyNew = vectorsFile.keys[v.keyNew];
      if (!keyNew || v.signatureNew === undefined) throw new Error('rotation vector incomplete');
      expect(v.headers.publicKeyNew).toBe(keyNew.publicKey);
      expect(await sign(input, await importPrivateKeySeed(keyNew.seed))).toBe(v.signatureNew);
      expect(await verifyRotation(input, { signature: v.signature, signatureNew: v.signatureNew }, key.publicKey)).toBe(true);
    }
  });

  it.each(vectorsFile.vectors)('$name: body agrees with the headers (plain ≤ 4 KB control, gzip envelope otherwise)', async (v) => {
    const bytes = bodyBytes(v.body);
    const kind = v.headers.kind;
    if (isControlKind(kind)) {
      expect(isGzip(bytes)).toBe(false);
      expect(bytes.byteLength).toBeLessThanOrEqual(4096);
      expect(v.headers.chunk).toEqual({ index: 0, total: 1 });
      expect(() => decodeControlMessage(kind, bytes)).not.toThrow();
    } else {
      expect(isGzip(bytes)).toBe(true);
      const envelope = parseEnvelope(await gunzip(bytes));
      expect(checkEnvelopeHeaders(envelope, v.headers)).toEqual([]);
    }
  });

  it.each(vectorsFile.negatives)('negative $name: verification fails', async (n) => {
    const v = vectorByName(n.vector);
    const key = vectorsFile.keys[v.key];
    if (!key) throw new Error(`unknown key ${v.key}`);
    const kept = Object.fromEntries(Object.entries(v.headers).filter(([k]) => !(n.patch.drop ?? []).includes(k as keyof SignedHeaders)));
    const input = {
      sourceId: n.patch.sourceId ?? v.sourceId,
      headers: { ...(kept as SignedHeaders), ...n.patch.headers },
      bodyBytes: bodyBytes(n.patch.body ?? v.body),
    };
    expect(await verify(input, v.signature, key.publicKey)).toBe(false);
    if (v.signatureNew !== undefined) {
      expect(await verifyRotation(input, { signature: v.signature, signatureNew: v.signatureNew }, key.publicKey)).toBe(false);
    }
  });

  it('wire headers round-trip through their X-Cloudmap-* names', () => {
    const v = vectorByName('rotate-key');
    const wire = headersToWire(v.headers);
    expect(Object.keys(wire).sort()).toEqual(
      ['X-Cloudmap-Agent', 'X-Cloudmap-Chunk', 'X-Cloudmap-Kind', 'X-Cloudmap-Public-Key', 'X-Cloudmap-Public-Key-New', 'X-Cloudmap-Scope', 'X-Cloudmap-Seq'].sort(),
    );
    expect(headersFromWire((name) => wire[name])).toEqual(v.headers);
    // header lookup is case-insensitive on the wire
    const lower = Object.fromEntries(Object.entries(wire).map(([k, val]) => [k.toLowerCase(), val]));
    expect(headersFromWire((name) => lower[name.toLowerCase()])).toEqual(v.headers);
  });

  it('control bodies in the vectors validate against the zod schemas', () => {
    const hello = JSON.parse(vectorByName('hello').body.value) as unknown;
    expect(HelloSchema.safeParse(hello).success).toBe(true);
    const rotate = JSON.parse(vectorByName('rotate-key').body.value) as unknown;
    expect(RotateKeySchema.safeParse(rotate).success).toBe(true);
  });
});

describe('schema/cloudmap.protocol.v1.json', () => {
  it('is exactly the schema generated from the protocol zod schemas (run `pnpm schema` when this fails)', () => {
    expect(readFileSync(schemaPath, 'utf8')).toBe(renderProtocolJsonSchema());
  });

  it('covers the envelope, the three control messages, the config response and the error body', () => {
    const schema = buildProtocolJsonSchema() as { $defs: Record<string, unknown>; $comment: string; anyOf: unknown[] };
    for (const id of ['Envelope', 'Hello', 'Heartbeat', 'RotateKey', 'ConfigResponse', 'ErrorBody', 'IngestableResource', 'ScopeRef']) {
      expect(schema.$defs).toHaveProperty(id);
    }
    expect(schema.$comment).toMatch(/DO NOT EDIT/);
    expect(JSON.stringify(schema)).toContain('"rotate-key"');
    expect(JSON.stringify(schema)).toContain('"disabled"');
  });
});
