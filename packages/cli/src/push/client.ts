// SPDX-License-Identifier: MIT

/**
 * HTTP side of a push: the four routes, the six signed `X-Cloudmap-*` headers
 * and the signature over the bytes actually sent.
 *
 * Every write is signed — there is no token-only write path — and the signature
 * covers the **compressed** bytes, so a server verifies exactly what it read.
 */
import { HEADER_NAMES, headersToWire, sign, signRotation } from '@mihari/cloudmap/protocol';
import type { ConfigResponse, SignedHeaders } from '@mihari/cloudmap/protocol';

import { CliError, authError, refusedError } from '../errors.js';

/** The ingest route a message goes to. */
export type IngestRoute = 'config' | 'hello' | 'heartbeat' | 'rotate-key' | 'snapshots' | 'imports';

/** A response, parsed as far as it can be. */
export interface IngestResponse {
  readonly status: number;
  readonly body: unknown;
  /** `error.code` of an `ErrorBody`, when the server sent one. */
  readonly errorCode?: string;
}

/** What every signed request needs. */
export interface SignedRequest {
  readonly baseUrl: string;
  readonly token: string;
  readonly sourceId: string;
  readonly route: Exclude<IngestRoute, 'config'>;
  readonly headers: SignedHeaders;
  readonly body: Uint8Array;
  readonly privateKey: CryptoKey;
  /** `application/json` for control messages, `application/octet-stream` for chunks. */
  readonly contentType: string;
  /** `gzip` on chunk routes; control messages are never compressed. */
  readonly contentEncoding?: string | undefined;
  /** Present on `rotate-key` only: the message is then signed with both keys. */
  readonly rotation?: { readonly newPrivateKey: CryptoKey } | undefined;
}

/** The ingest base URL without its trailing slash. */
export const normalizeBaseUrl = (url: string): string => url.replace(/\/+$/, '');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** `error.code` of an `ErrorBody`, if there is one. */
export const errorCodeOf = (body: unknown): string | undefined => {
  if (!isRecord(body) || !isRecord(body.error)) return undefined;
  const { code } = body.error;
  return typeof code === 'string' ? code : undefined;
};

/** Copies bytes into a fresh `ArrayBuffer`, the shape `fetch` accepts as a body. */
const bodyBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
};

const parseBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

const toResponse = async (response: Response): Promise<IngestResponse> => {
  const body = await parseBody(response);
  const code = errorCodeOf(body);
  return { status: response.status, body, ...(code === undefined ? {} : { errorCode: code }) };
};

/** `GET config` — the only token-only route; it is where `sourceId` comes from. */
export const fetchConfig = async (baseUrl: string, token: string, scope: string): Promise<IngestResponse> => {
  const url = `${normalizeBaseUrl(baseUrl)}/config?scope=${encodeURIComponent(scope)}`;
  return await toResponse(await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } }));
};

/** The signature header(s) of one request: two of them on a rotation. */
const signatureHeaders = async (request: SignedRequest): Promise<Readonly<Record<string, string>>> => {
  const input = { sourceId: request.sourceId, headers: request.headers, bodyBytes: request.body };
  if (request.rotation === undefined) return { [HEADER_NAMES.signature]: await sign(input, request.privateKey) };
  const both = await signRotation(input, request.privateKey, request.rotation.newPrivateKey);
  return { [HEADER_NAMES.signature]: both.signature, [HEADER_NAMES.signatureNew]: both.signatureNew };
};

/** Signs the request over `(sourceId, headers, bodyBytes)` and sends it. */
export const sendSigned = async (request: SignedRequest): Promise<IngestResponse> => {
  const signatures = await signatureHeaders(request);
  const response = await fetch(`${normalizeBaseUrl(request.baseUrl)}/${request.route}`, {
    method: 'POST',
    headers: {
      ...headersToWire(request.headers),
      ...signatures,
      authorization: `Bearer ${request.token}`,
      'content-type': request.contentType,
      ...(request.contentEncoding === undefined ? {} : { 'content-encoding': request.contentEncoding }),
      accept: 'application/json',
    },
    body: bodyBuffer(request.body),
  });
  return await toResponse(response);
};

/** `sourceId` of a config-shaped response body. */
export const sourceIdOf = (body: unknown): string | undefined =>
  isRecord(body) && typeof body.sourceId === 'string' ? body.sourceId : undefined;

/** `config` of a config-shaped response body. */
export const configOf = (body: unknown): Partial<ConfigResponse['config']> =>
  isRecord(body) && isRecord(body.config) ? (body.config as Partial<ConfigResponse['config']>) : {};

/** `accepted` of a POST response body. */
export const acceptedOf = (body: unknown): boolean | undefined =>
  isRecord(body) && typeof body.accepted === 'boolean' ? body.accepted : undefined;

/**
 * `lastSeq` of a response body — the highest sequence number the server has
 * already recorded for this scope.
 *
 * It is the server's self-healing signal: anything at or below it is discarded
 * with `202 { accepted: false }`, so an agent whose clock ran ahead and then
 * came back (NTP correction, VM snapshot restore) must adopt this number
 * instead of its own, or every push it makes is silently dropped for ever.
 */
export const lastSeqOf = (body: unknown): number | undefined =>
  isRecord(body) && typeof body.lastSeq === 'number' && Number.isSafeInteger(body.lastSeq) ? body.lastSeq : undefined;

const REFUSAL_STATUSES: ReadonlySet<number> = new Set([402, 409, 413, 429]);

/** One-line description of a failure, `error.message` included when the server sent one. */
export const describeResponse = (route: string, response: IngestResponse): string => {
  const body = isRecord(response.body) && isRecord(response.body.error) ? response.body.error : undefined;
  const message = typeof body?.message === 'string' ? `: ${body.message}` : '';
  const code = response.errorCode === undefined ? '' : ` ${response.errorCode}`;
  return `${route} answered ${String(response.status)}${code}${message}`;
};

/**
 * Maps a non-2xx response onto the exit-code table: 401/403 are auth (4),
 * 402/409/413/429 are a server refusal (5), anything else is an error (1).
 */
export const failureFor = (route: string, response: IngestResponse): CliError => {
  const description = describeResponse(route, response);
  if (response.status === 401 || response.status === 403) return authError('E_PUSH_UNAUTHORIZED', description);
  if (REFUSAL_STATUSES.has(response.status)) return refusedError('E_PUSH_REFUSED', description);
  return new CliError('E_PUSH_FAILED', description);
};
