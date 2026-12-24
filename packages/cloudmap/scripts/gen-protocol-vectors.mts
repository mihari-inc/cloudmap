// SPDX-License-Identifier: MIT
/**
 * Writes `fixtures/protocol/vectors.json`: deterministic sign/verify test vectors of the
 * `cloudmap.snapshot/v1` wire contract (keys, headers, body bytes, preimage digest,
 * expected signatures, negatives) shared with every server implementation's test suite.
 *
 * Keys are the RFC 8032 §7.1 TEST 1 / TEST 2 seeds, so the public keys are checkable
 * against the RFC and Ed25519 signatures are deterministic. Run from `packages/cloudmap`:
 * `node --disable-warning=ExperimentalWarning --experimental-strip-types --import ./scripts/lib/ts-hook.mjs scripts/gen-protocol-vectors.mts`
 * The gzip bytes of the snapshot vectors are stored verbatim (gzip output is not
 * portable across zlib versions), so regenerating rewrites them — commit deliberately.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sha256Hex } from '../src/model/ids.js';
import type { Snapshot } from '../src/model/snapshot.js';
import { chunkEnvelope, gzip } from '../src/protocol/chunk.js';
import { buildEnvelope, controlHeaders, encodeControlMessage } from '../src/protocol/envelope.js';
import type { SignedHeaders } from '../src/protocol/envelope.js';
import { fingerprint } from '../src/protocol/fingerprint.js';
import { base64Encode, buildPreimage, importPrivateKeySeed, publicKeyFromPrivate, sign, signRotation } from '../src/protocol/sign.js';
import type { SignInput } from '../src/protocol/sign.js';

const root = new URL('../../../', import.meta.url);
const output = new URL('fixtures/protocol/vectors.json', root);
const snapshot = JSON.parse(readFileSync(new URL('fixtures/snapshots/aws-small.json', root), 'utf8')) as Snapshot;

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/.{2}/g) ?? [], (h) => Number.parseInt(h, 16));
const SEEDS = {
  agent: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
  rotated: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
} as const;
const SOURCE_ID = '00000000-0000-4000-8000-000000000001';
const SCOPE = '123456789012';
const VERSION = '0.1.0';

const keyOf = async (seedHex: string) => {
  const seed = base64Encode(hexToBytes(seedHex));
  const privateKey = await importPrivateKeySeed(seed);
  const publicKey = await publicKeyFromPrivate(privateKey);
  return { seed, publicKey, fingerprint: await fingerprint(publicKey), privateKey };
};

const utf8 = (bytes: Uint8Array) => ({ encoding: 'utf8', value: new TextDecoder().decode(bytes) });
const b64 = (bytes: Uint8Array) => ({ encoding: 'base64', value: base64Encode(bytes) });

const main = async () => {
  const agent = await keyOf(SEEDS.agent);
  const rotated = await keyOf(SEEDS.rotated);
  const base = { agent: agent.fingerprint, scope: SCOPE, publicKey: agent.publicKey };
  const vector = async (name: string, headers: SignedHeaders, bodyBytes: Uint8Array, body: unknown, keyNew?: typeof rotated) => {
    const input: SignInput = { sourceId: SOURCE_ID, headers, bodyBytes };
    const preimageSha256 = await sha256Hex(buildPreimage(input));
    const signatures = keyNew ? await signRotation(input, agent.privateKey, keyNew.privateKey) : { signature: await sign(input, agent.privateKey) };
    return { name, key: 'agent', ...(keyNew ? { keyNew: 'rotated' } : {}), sourceId: SOURCE_ID, headers, body, preimageSha256, ...signatures };
  };

  const helloBytes = encodeControlMessage({
    agent: { id: agent.fingerprint, version: VERSION, engineVersion: VERSION },
    scope: snapshot.scopes[0] ?? { provider: 'aws', externalId: SCOPE },
    statsByKind: { account: 1, region: 1, vpc: 1, subnet: 2, instance: 2 },
  });
  const heartbeatBytes = encodeControlMessage({ agent: { id: agent.fingerprint, version: VERSION }, scope: { externalId: SCOPE }, stats: { resources: 11 } });
  const rotateBytes = encodeControlMessage({ agent: { id: agent.fingerprint }, scope: { externalId: SCOPE } });

  const envelope = buildEnvelope({ snapshot, agent: { id: agent.fingerprint, version: VERSION, publicKey: agent.publicKey, engineVersion: VERSION }, seq: 3 });
  const chunks = chunkEnvelope(envelope, { maxBytes: 8 * 1024 * 1024, maxResources: 6 });
  const chunkVectors = await Promise.all(
    chunks.map(async (chunk) => {
      const packed = await gzip(chunk.bytes);
      const headers: SignedHeaders = { ...base, seq: 3, chunk: { index: chunk.index, total: chunk.total }, kind: 'snapshot' };
      return vector(`snapshot-chunk-${chunk.index}-of-${chunk.total}`, headers, packed, b64(packed));
    }),
  );

  const rotateHeaders = controlHeaders({ ...base, seq: 4, kind: 'rotate-key', publicKeyNew: rotated.publicKey });
  const vectors = [
    await vector('hello', controlHeaders({ ...base, seq: 1, kind: 'hello' }), helloBytes, utf8(helloBytes)),
    await vector('heartbeat', controlHeaders({ ...base, seq: 2, kind: 'heartbeat' }), heartbeatBytes, utf8(heartbeatBytes)),
    ...chunkVectors,
    await vector('rotate-key', rotateHeaders, rotateBytes, utf8(rotateBytes), rotated),
  ];

  const negatives = [
    { name: 'tampered-agent', vector: 'hello', patch: { headers: { agent: rotated.fingerprint } } },
    { name: 'tampered-scope', vector: 'hello', patch: { headers: { scope: '999999999999' } } },
    { name: 'tampered-seq', vector: 'hello', patch: { headers: { seq: 2 } } },
    { name: 'tampered-chunk', vector: 'snapshot-chunk-0-of-2', patch: { headers: { chunk: { index: 1, total: 2 } } } },
    { name: 'tampered-kind', vector: 'snapshot-chunk-0-of-2', patch: { headers: { kind: 'delta' } } },
    { name: 'tampered-public-key', vector: 'hello', patch: { headers: { publicKey: rotated.publicKey } } },
    { name: 'added-public-key-new', vector: 'heartbeat', patch: { headers: { publicKeyNew: rotated.publicKey } } },
    { name: 'dropped-public-key-new', vector: 'rotate-key', patch: { drop: ['publicKeyNew'] } },
    { name: 'tampered-body', vector: 'heartbeat', patch: { body: utf8(encodeControlMessage({ agent: { id: agent.fingerprint, version: VERSION }, scope: { externalId: SCOPE }, stats: { resources: 12 } })) } },
    { name: 'wrong-source-id', vector: 'hello', patch: { sourceId: '00000000-0000-4000-8000-000000000002' } },
  ];

  const file = {
    $comment:
      'Test vectors of the cloudmap.snapshot/v1 wire contract (docs/protocol/snapshot-v1.md). Generated by packages/cloudmap/scripts/gen-protocol-vectors.mts; keys are RFC 8032 §7.1 TEST 1 (agent) and TEST 2 (rotated) seeds. Servers load this file unchanged and assert sign/verify parity. Body bytes are exact: utf8 for plain control messages, base64 for gzip envelope chunks.',
    schema: 'cloudmap.snapshot/v1',
    preimage: 'sha256("cloudmap.snapshot/v1" + "\\n" + sourceId + "\\n" + agent + "\\n" + scope + "\\n" + seq + "\\n" + index/total + "\\n" + kind + "\\n" + publicKey + "\\n" + (publicKeyNew ?? "") + "\\n" + bodyBytes), signed with Ed25519',
    keys: {
      agent: { seed: agent.seed, publicKey: agent.publicKey, fingerprint: agent.fingerprint },
      rotated: { seed: rotated.seed, publicKey: rotated.publicKey, fingerprint: rotated.fingerprint },
    },
    vectors,
    negatives,
  };
  writeFileSync(output, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`wrote ${fileURLToPath(output)} (${vectors.length} vectors, ${negatives.length} negatives)`);
};

await main();
