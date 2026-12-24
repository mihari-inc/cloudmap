// SPDX-License-Identifier: MIT

/**
 * The two halves of the wire, checked against each other with no infrastructure.
 *
 * Everything upstream of this file proves the provider produces a valid
 * snapshot; `fixtures/protocol/vectors.json` proves the ingest service verifies
 * a documented preimage. Nothing proved that a snapshot *this provider* built
 * goes through `./protocol` and comes out as bytes that preimage accepts —
 * which is the whole point of the run. So: recorded fixtures in, envelope,
 * chunks, gzip, signature out, and the preimage recomputed by hand from the
 * sentence in `vectors.json` rather than by calling the same helper twice.
 *
 * The key is RFC 8032 §7.1 TEST 1, the one the vectors file and the server
 * fixtures already share.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

import { safeValidateSnapshot } from '@mihari/cloudmap';
import {
  PROTOCOL_DOMAIN,
  buildEnvelope,
  buildPreimage,
  canonicalHeaders,
  chunkEnvelope,
  chunkHeaders,
  fingerprint,
  importPrivateKeySeed,
  mergeChunks,
  parseEnvelope,
  publicKeyFromPrivate,
  sign,
  verify,
} from '@mihari/cloudmap/protocol';
import type { SignedHeaders } from '@mihari/cloudmap/protocol';
import { describe, expect, it } from 'vitest';

import { ESTATE_FIXTURE } from './__fixtures__/estate.js';
import { scanAws } from './discover.js';
import { createRecordedApi } from './testing.js';

interface VectorsFile {
  readonly preimage: string;
  readonly keys: Readonly<Record<string, { readonly seed: string; readonly publicKey: string; readonly fingerprint: string }>>;
}

const vectors = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../fixtures/protocol/vectors.json', import.meta.url)), 'utf8'),
) as VectorsFile;

const SOURCE_ID = '00000000-0000-4000-8000-000000000001';
const SEQ = 1_788_968_294;

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The preimage as `vectors.json` spells it, rebuilt from the sentence and not from the library. */
const preimageByHand = (sourceId: string, headers: SignedHeaders, body: Uint8Array): Uint8Array => {
  const text = [
    PROTOCOL_DOMAIN,
    sourceId,
    headers.agent,
    headers.scope,
    String(headers.seq),
    `${String(headers.chunk.index)}/${String(headers.chunk.total)}`,
    headers.kind,
    headers.publicKey,
    headers.publicKeyNew ?? '',
    '',
  ].join('\n');
  const prefix = new TextEncoder().encode(text);
  const out = new Uint8Array(prefix.byteLength + body.byteLength);
  out.set(prefix, 0);
  out.set(body, prefix.byteLength);
  return out;
};

describe('an AWS snapshot on the wire', () => {
  it('signs and verifies under the preimage the ingest service checks', async () => {
    const key = vectors.keys['agent'];
    if (key === undefined) throw new Error('the vectors file carries no agent key');
    const privateKey = await importPrivateKeySeed(key.seed);
    const publicKey = await publicKeyFromPrivate(privateKey);
    expect(publicKey).toBe(key.publicKey);
    const agentId = await fingerprint(publicKey);
    expect(agentId).toBe(key.fingerprint);

    const { snapshot } = await scanAws(createRecordedApi(ESTATE_FIXTURE), {
      regions: ['eu-west-1'],
      observedAt: '2026-09-09T00:00:00.000Z',
      paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
    });
    expect(safeValidateSnapshot(snapshot).ok).toBe(true);

    const envelope = buildEnvelope({
      snapshot,
      agent: { id: agentId, version: '0.1.0', engineVersion: '0.1.0', publicKey },
      seq: SEQ,
      kind: 'snapshot',
    });
    const chunks = chunkEnvelope(envelope);
    expect(chunks.length).toBeGreaterThan(0);

    const base = { agent: agentId, scope: envelope.scope.externalId, seq: SEQ, kind: 'snapshot' as const, publicKey };
    for (const chunk of chunks) {
      const headers = chunkHeaders(base, { index: chunk.index, total: chunk.total });
      // Exactly what the CLI puts on the wire: gzip of the serialised chunk.
      const body = new Uint8Array(gzipSync(Buffer.from(chunk.bytes)));
      const input = { sourceId: SOURCE_ID, headers, bodyBytes: body };

      expect(sha256Hex(buildPreimage(input))).toBe(sha256Hex(preimageByHand(SOURCE_ID, headers, body)));
      expect(canonicalHeaders(headers).split('\n')).toHaveLength(7);

      const signature = await sign(input, privateKey);
      expect(signature.startsWith('ed25519:')).toBe(true);
      expect(await verify(input, signature, publicKey)).toBe(true);

      // A server that read one byte differently must reject: the signature
      // covers the compressed bytes, not the JSON behind them.
      const tampered = new Uint8Array(body);
      tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
      expect(await verify({ ...input, bodyBytes: tampered }, signature, publicKey)).toBe(false);
    }

    // And the server's own next step: inflate, parse, reassemble.
    const received = chunks.map((chunk) => parseEnvelope(gunzipSync(gzipSync(Buffer.from(chunk.bytes)))));
    expect(mergeChunks(received).resources).toHaveLength(snapshot.resources.length);
  });

  it('names the preimage the same way the vectors file does', () => {
    expect(vectors.preimage).toContain(PROTOCOL_DOMAIN);
    expect(vectors.preimage).toContain('sourceId');
    expect(vectors.preimage).toContain('index/total');
    expect(vectors.preimage).toContain('bodyBytes');
  });
});
