// SPDX-License-Identifier: MIT

/**
 * One signed conversation with an ingest endpoint.
 *
 * `push` and `agent` speak the same wire, so they share this module rather than
 * each keeping their own idea of it: the control messages (`hello`, `heartbeat`,
 * `rotate-key`), the chunking and compression of an envelope, and the headers
 * every one of them is signed over. Nothing here decides policy — when to say
 * hello, how long to wait, what to do with a `403` — that belongs to the caller.
 */
import {
  chunkEnvelope,
  chunkHeaders,
  controlHeaders,
  encodeControlMessage,
  gzip,
} from '@mihari/cloudmap/protocol';
import type { ControlKind, ControlMessage, Envelope, EnvelopeKind, SignedHeaders } from '@mihari/cloudmap/protocol';

import { sendSigned } from './client.js';
import type { IngestResponse } from './client.js';
import type { SigningIdentity } from './credentials.js';
import type { AgentIdentity } from './envelope.js';

/** Everything a signed message needs, resolved once per run. */
export interface SessionConfig {
  readonly baseUrl: string;
  readonly token: string;
  /** The DataSource uuid `GET config` returned; every signature is bound to it. */
  readonly sourceId: string;
  readonly key: SigningIdentity;
  readonly agent: AgentIdentity;
  /** `ScopeRef.externalId` of the scope being pushed. */
  readonly scope: string;
}

/** The ingest route an envelope kind goes to. */
export const routeFor = (kind: EnvelopeKind): 'snapshots' | 'imports' => (kind === 'declared' ? 'imports' : 'snapshots');

/** Sends one plain, signed control message (`hello`, `heartbeat`, `rotate-key`). */
export const sendControl = async (
  session: SessionConfig,
  kind: ControlKind,
  body: ControlMessage,
  seq: number,
): Promise<IngestResponse> =>
  await sendSigned({
    baseUrl: session.baseUrl,
    token: session.token,
    sourceId: session.sourceId,
    route: kind === 'rotate-key' ? 'rotate-key' : kind === 'heartbeat' ? 'heartbeat' : 'hello',
    headers: controlHeaders({ agent: session.agent.id, scope: session.scope, seq, kind, publicKey: session.agent.publicKey }),
    body: encodeControlMessage(body),
    privateKey: session.key.privateKey,
    contentType: 'application/json',
  });

/**
 * Sends the `rotate-key` control message, signed twice.
 *
 * The pinned key signs `X-Cloudmap-Signature` and the new key signs
 * `X-Cloudmap-Signature-New`; both keys are inside the preimage, so the server
 * gets proof of possession of both from one message.
 */
export const sendRotation = async (
  session: SessionConfig,
  body: ControlMessage,
  seq: number,
  next: { readonly publicKey: string; readonly privateKey: CryptoKey },
): Promise<IngestResponse> =>
  await sendSigned({
    baseUrl: session.baseUrl,
    token: session.token,
    sourceId: session.sourceId,
    route: 'rotate-key',
    headers: controlHeaders({
      agent: session.agent.id,
      scope: session.scope,
      seq,
      kind: 'rotate-key',
      publicKey: session.agent.publicKey,
      publicKeyNew: next.publicKey,
    }),
    body: encodeControlMessage(body),
    privateKey: session.key.privateKey,
    contentType: 'application/json',
    rotation: { newPrivateKey: next.privateKey },
  });

/** One chunk of an envelope: its signed headers and the gzip bytes they cover. */
export interface PreparedChunk {
  readonly headers: SignedHeaders;
  readonly body: Uint8Array;
  readonly index: number;
  readonly total: number;
}

/**
 * Splits, compresses and labels an envelope.
 *
 * @param session - the conversation the chunks belong to.
 * @param envelope - the envelope to send.
 * @returns one entry per chunk, in order, each already gzipped.
 */
export const prepareChunks = async (session: SessionConfig, envelope: Envelope): Promise<readonly PreparedChunk[]> => {
  const base = {
    agent: session.agent.id,
    scope: envelope.scope.externalId,
    seq: envelope.seq,
    kind: envelope.kind,
    publicKey: session.agent.publicKey,
  };
  return await Promise.all(
    chunkEnvelope(envelope).map(async (chunk) => ({
      headers: chunkHeaders(base, { index: chunk.index, total: chunk.total }),
      body: await gzip(chunk.bytes),
      index: chunk.index,
      total: chunk.total,
    })),
  );
};

/** Sends one prepared chunk. */
export const sendChunk = async (session: SessionConfig, kind: EnvelopeKind, chunk: PreparedChunk): Promise<IngestResponse> =>
  await sendSigned({
    baseUrl: session.baseUrl,
    token: session.token,
    sourceId: session.sourceId,
    route: routeFor(kind),
    headers: chunk.headers,
    body: chunk.body,
    privateKey: session.key.privateKey,
    contentType: 'application/octet-stream',
    contentEncoding: 'gzip',
  });
