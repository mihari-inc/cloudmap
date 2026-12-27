// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { MAX_LISTED_ISSUES } from '../bounded-parse.js';
import type { Snapshot } from '../model/snapshot.js';
import {
  CONTROL_KINDS,
  ENVELOPE_KINDS,
  EnvelopeSchema,
  HEADER_NAMES,
  HeartbeatSchema,
  HelloSchema,
  MAX_CONTROL_MESSAGE_BYTES,
  MESSAGE_KINDS,
  RotateKeySchema,
  buildEnvelope,
  checkEnvelopeHeaders,
  controlHeaders,
  decodeControlMessage,
  encodeControlMessage,
  headersFromWire,
  headersToWire,
  isControlKind,
  parseChunkHeader,
  parseEnvelope,
  serializeEnvelope,
} from './envelope.js';
import type { Envelope, SignedHeaders } from './envelope.js';
import { isGzip } from './chunk.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const awsSmall = JSON.parse(readFileSync(`${fixturesDir}aws-small.json`, 'utf8')) as Snapshot;

const AGENT = 'aaaa-bbbb-cccc-dddd-eeee-ffff-gggg-hhhh';
const PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const agent = { id: AGENT, version: '0.1.0', publicKey: PUB, engineVersion: '0.1.0' };

const envelope = (): Envelope => buildEnvelope({ snapshot: awsSmall, agent, seq: 4 });

const refusalOf = (body: unknown): { readonly code?: string; readonly problems?: number } => {
  try {
    parseEnvelope(JSON.stringify(body));
    return {};
  } catch (error) {
    const { code, cause } = error as { readonly code: string; readonly cause: readonly unknown[] };
    return { code, problems: cause.length };
  }
};

describe('message kinds', () => {
  it('EnvelopeKind ⊂ MessageKind and the control kinds are the complement', () => {
    expect([...MESSAGE_KINDS]).toEqual(['hello', 'snapshot', 'delta', 'declared', 'heartbeat', 'rotate-key']);
    expect([...ENVELOPE_KINDS]).toEqual(['snapshot', 'delta', 'declared']);
    expect([...CONTROL_KINDS]).toEqual(['hello', 'heartbeat', 'rotate-key']);
    expect(isControlKind('hello')).toBe(true);
    expect(isControlKind('snapshot')).toBe(false);
  });
});

describe('control messages', () => {
  it('HelloSchema / HeartbeatSchema / RotateKeySchema accept the documented bodies', () => {
    expect(
      HelloSchema.safeParse({
        agent: { id: AGENT, version: '0.1.0', engineVersion: '0.1.0' },
        scope: { provider: 'kubernetes', externalId: 'c-1', name: 'prod', platform: 'eks', region: 'eu-west-1' },
        statsByKind: { pod: 12, deployment: 3 },
      }).success,
    ).toBe(true);
    expect(HeartbeatSchema.safeParse({ agent: { id: AGENT, version: '0.1.0' }, scope: { externalId: 'c-1' } }).success).toBe(true);
    expect(HeartbeatSchema.safeParse({ agent: { id: AGENT, version: '0.1.0' }, scope: { externalId: 'c-1' }, stats: { resources: 12 } }).success).toBe(true);
    expect(RotateKeySchema.safeParse({ agent: { id: AGENT }, scope: { externalId: 'c-1' } }).success).toBe(true);
    expect(HelloSchema.safeParse({ agent: { id: AGENT }, scope: { externalId: 'c-1' } }).success).toBe(false);
  });

  it('encodes plain JSON, never compressed, and refuses bodies above 4 KB', () => {
    const bytes = encodeControlMessage({ agent: { id: AGENT }, scope: { externalId: 'c-1' } });
    expect(MAX_CONTROL_MESSAGE_BYTES).toBe(4096);
    expect(isGzip(bytes)).toBe(false);
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_CONTROL_MESSAGE_BYTES);
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ agent: { id: AGENT }, scope: { externalId: 'c-1' } });
    const big = { agent: { id: AGENT, version: '0.1.0' }, scope: { externalId: 'c-1' }, stats: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`kind_${i}`, i])) };
    expect(() => encodeControlMessage(big)).toThrow(expect.objectContaining({ code: 'E_CONTROL_MESSAGE_TOO_LARGE' }));
  });

  it('decodes and validates a control body by kind', () => {
    const bytes = encodeControlMessage({ agent: { id: AGENT, version: '0.1.0' }, scope: { externalId: 'c-1' } });
    expect(decodeControlMessage('heartbeat', bytes)).toEqual({ agent: { id: AGENT, version: '0.1.0' }, scope: { externalId: 'c-1' } });
    expect(() => decodeControlMessage('hello', bytes)).toThrow(expect.objectContaining({ code: 'E_CONTROL_MESSAGE_INVALID' }));
    expect(() => decodeControlMessage('hello', new TextEncoder().encode('{not json'))).toThrow(expect.objectContaining({ code: 'E_CONTROL_MESSAGE_INVALID' }));
    expect(() => decodeControlMessage('hello', new Uint8Array(4097))).toThrow(expect.objectContaining({ code: 'E_CONTROL_MESSAGE_TOO_LARGE' }));
  });

  it('controlHeaders always carries chunk 0/1', () => {
    const h = controlHeaders({ agent: AGENT, scope: 'c-1', seq: 1, kind: 'hello', publicKey: PUB });
    expect(h).toEqual({ agent: AGENT, scope: 'c-1', seq: 1, chunk: { index: 0, total: 1 }, kind: 'hello', publicKey: PUB });
    expect('publicKeyNew' in h).toBe(false);
  });
});

describe('wire headers', () => {
  const headers: SignedHeaders = { agent: AGENT, scope: 's', seq: 3, chunk: { index: 1, total: 2 }, kind: 'snapshot', publicKey: PUB };

  it('serialises the six names and omits Public-Key-New when absent', () => {
    expect(headersToWire(headers)).toEqual({
      [HEADER_NAMES.agent]: AGENT,
      [HEADER_NAMES.scope]: 's',
      [HEADER_NAMES.seq]: '3',
      [HEADER_NAMES.chunk]: '1/2',
      [HEADER_NAMES.kind]: 'snapshot',
      [HEADER_NAMES.publicKey]: PUB,
    });
    expect(HEADER_NAMES.signature).toBe('X-Cloudmap-Signature');
    expect(HEADER_NAMES.signatureNew).toBe('X-Cloudmap-Signature-New');
  });

  it('parses and rejects malformed values with E_BAD_HEADERS', () => {
    const wire = headersToWire(headers);
    expect(headersFromWire((n) => wire[n])).toEqual(headers);
    const bad = (patch: Record<string, string | undefined>) => () => headersFromWire((n) => (n in patch ? patch[n] : wire[n]));
    expect(bad({ [HEADER_NAMES.seq]: '0' })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
    expect(bad({ [HEADER_NAMES.seq]: '1.5' })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
    expect(bad({ [HEADER_NAMES.chunk]: '2/2' })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
    expect(bad({ [HEADER_NAMES.chunk]: '0/0' })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
    expect(bad({ [HEADER_NAMES.kind]: 'push' })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
    expect(bad({ [HEADER_NAMES.publicKey]: undefined })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
    expect(bad({ [HEADER_NAMES.agent]: '' })).toThrow(expect.objectContaining({ code: 'E_BAD_HEADERS' }));
  });

  it('parseChunkHeader accepts only "<index>/<total>" with 0 ≤ index < total', () => {
    expect(parseChunkHeader('0/1')).toEqual({ index: 0, total: 1 });
    expect(parseChunkHeader('3/4')).toEqual({ index: 3, total: 4 });
    expect(parseChunkHeader('4/4')).toBeUndefined();
    expect(parseChunkHeader('-1/4')).toBeUndefined();
    expect(parseChunkHeader('a/b')).toBeUndefined();
    expect(parseChunkHeader('01/2')).toBeUndefined();
  });
});

describe('envelope', () => {
  it('buildEnvelope maps a live snapshot to kind snapshot and a declared one to kind declared', () => {
    const e = envelope();
    expect(EnvelopeSchema.safeParse(e).success).toBe(true);
    expect(e.kind).toBe('snapshot');
    expect(e.scope).toEqual(awsSmall.scopes[0]);
    expect(e.observedAt).toBe(awsSmall.takenAt);
    expect(e.resources).toHaveLength(awsSmall.resources.length);
    expect(e.deleted).toEqual([]);
    const declared = buildEnvelope({ snapshot: { ...awsSmall, kind: 'declared', ref: 'serial:42' }, agent, seq: 1 });
    expect(declared.kind).toBe('declared');
    expect(declared.ref).toBe('serial:42');
    expect(() => buildEnvelope({ snapshot: { ...awsSmall, scopes: [] }, agent, seq: 1 })).toThrow(expect.objectContaining({ code: 'E_ENVELOPE_INVALID' }));
  });

  it('serializes as canonical JSON and parses back; a corrupt body is E_ENVELOPE_INVALID', () => {
    const e = envelope();
    const bytes = serializeEnvelope(e);
    const textBody = new TextDecoder().decode(bytes);
    expect(textBody.indexOf('"agent"')).toBeLessThan(textBody.indexOf('"schema"')); // sorted keys
    expect(parseEnvelope(bytes)).toEqual(e);
    expect(parseEnvelope(textBody)).toEqual(e);
    expect(() => parseEnvelope('{"schema":"nope"}')).toThrow(expect.objectContaining({ code: 'E_ENVELOPE_INVALID' }));
    expect(() => parseEnvelope('not json')).toThrow(expect.objectContaining({ code: 'E_ENVELOPE_INVALID' }));
  });

  it.each([
    ['of the wrong type', { deleted: Array(300_000).fill(0) }],
    ['refused by a rule', { deleted: Array(300_000).fill({ id: '' }) }],
  ])('keeps the first problems only of a body with hundreds of thousands of entries %s', (_what, lists) => {
    expect(refusalOf({ ...envelope(), ...lists })).toEqual({ code: 'E_ENVELOPE_INVALID', problems: MAX_LISTED_ISSUES });
  });

  it('lists as many of a resource with hundreds of thousands of bad ports', () => {
    const [first] = envelope().resources;
    const network = { privateIps: [], publicIps: [], dnsNames: [], ports: Array(300_000).fill(-1) };
    expect(refusalOf({ ...envelope(), resources: [{ ...first, network }] })).toEqual({ code: 'E_ENVELOPE_INVALID', problems: MAX_LISTED_ISSUES });
  });

  it('checkEnvelopeHeaders lists every field that disagrees with the signed headers', () => {
    const e = envelope();
    const ok: SignedHeaders = { agent: AGENT, scope: e.scope.externalId, seq: 4, chunk: { index: 0, total: 1 }, kind: 'snapshot', publicKey: PUB };
    expect(checkEnvelopeHeaders(e, ok)).toEqual([]);
    const bad: SignedHeaders = { ...ok, agent: 'x', scope: 'y', seq: 5, kind: 'delta', publicKey: 'QUJD' };
    expect([...checkEnvelopeHeaders(e, bad)].sort()).toEqual(['agent.id', 'agent.publicKey', 'kind', 'scope.externalId', 'seq']);
    expect(checkEnvelopeHeaders(e, { ...ok, kind: 'hello' })).toEqual(['kind']);
  });
});
