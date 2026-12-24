// SPDX-License-Identifier: MIT

/**
 * Signing side of the `cloudmap.snapshot/v1` wire contract: preimage, Ed25519
 * signatures and key helpers. Universal code — WebCrypto (`globalThis.crypto.subtle`)
 * only, no Node import, so it runs in Node ≥ 22.13, Workers, Deno, Bun and browsers.
 */
import { CloudmapError } from '../errors.js';
import { sha256Bytes } from '../model/ids.js';
import type { SignedHeaders } from './envelope.js';

/** Domain separator, first line of every preimage. */
export const PROTOCOL_DOMAIN = 'cloudmap.snapshot/v1';
/** Prefix of the `X-Cloudmap-Signature` value. */
export const SIGNATURE_PREFIX = 'ed25519:';
export const ED25519_PUBLIC_KEY_BYTES = 32;
export const ED25519_SEED_BYTES = 32;
export const ED25519_SIGNATURE_BYTES = 64;

export const E_BAD_KEY = 'E_BAD_KEY';
export const E_BAD_BASE64 = 'E_BAD_BASE64';
export const E_WEBCRYPTO_UNAVAILABLE = 'E_WEBCRYPTO_UNAVAILABLE';

const ED25519 = { name: 'Ed25519' } as const;
/** DER prefix of a PKCS#8 Ed25519 private key (RFC 8410 §7); the 32-byte seed follows. */
const PKCS8_ED25519_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const BASE64_CHUNK = 0x8000;
const NEWLINE = '\n';

/** The parts a signature covers. `sourceId` is the server-chosen channel id (`channelId` in older notes). */
export interface SignInput {
  readonly sourceId: string;
  readonly headers: SignedHeaders;
  /** The body exactly as sent: gzip bytes on snapshot routes, plain JSON on control routes. */
  readonly bodyBytes: Uint8Array;
}

/** Both signatures of a `rotate-key` message. */
export interface RotationSignatures {
  /** `X-Cloudmap-Signature`, made with the pinned key. */
  readonly signature: string;
  /** `X-Cloudmap-Signature-New`, made with the new key. */
  readonly signatureNew: string;
}

const subtle = (): SubtleCrypto => {
  const api = globalThis.crypto?.subtle;
  if (api === undefined) throw new CloudmapError(E_WEBCRYPTO_UNAVAILABLE, 'WebCrypto (crypto.subtle) is not available in this runtime');
  return api;
};

/** Copies into a fresh ArrayBuffer-backed view (WebCrypto refuses SharedArrayBuffer-backed input). */
const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

/** Standard base64 (RFC 4648 §4) of raw bytes. */
export const base64Encode = (bytes: Uint8Array): string => {
  const parts = Array.from({ length: Math.ceil(bytes.length / BASE64_CHUNK) }, (_, i) =>
    String.fromCharCode(...bytes.subarray(i * BASE64_CHUNK, (i + 1) * BASE64_CHUNK)),
  );
  return btoa(parts.join(''));
};

/** Decodes standard base64; `undefined` when the text is not well-formed base64. */
export const tryBase64Decode = (text: string): Uint8Array | undefined => {
  if (text.length % 4 !== 0 || !BASE64_PATTERN.test(text)) return undefined;
  const binary = atob(text);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

/** Decodes standard base64; throws `CloudmapError` (`E_BAD_BASE64`) when malformed. */
export const base64Decode = (text: string): Uint8Array => {
  const bytes = tryBase64Decode(text);
  if (bytes === undefined) throw new CloudmapError(E_BAD_BASE64, 'Malformed base64 text');
  return bytes;
};

const base64UrlToBase64 = (text: string): string => {
  const unpadded = text.replaceAll('-', '+').replaceAll('_', '/');
  return unpadded + '='.repeat((4 - (unpadded.length % 4)) % 4);
};

/**
 * `canonical(headers)` (normative): the six signed values joined by `\n` in the
 * fixed order Agent, Scope, Seq, Chunk, Kind, Public-Key, then `\n` + Public-Key-New
 * (empty string when absent — so a rotation binds both keys to both signatures).
 */
export const canonicalHeaders = (headers: SignedHeaders): string =>
  [
    headers.agent,
    headers.scope,
    String(headers.seq),
    `${headers.chunk.index}/${headers.chunk.total}`,
    headers.kind,
    headers.publicKey,
    headers.publicKeyNew ?? '',
  ].join(NEWLINE);

/**
 * Preimage bytes (normative, byte-exact):
 * `"cloudmap.snapshot/v1" + "\n" + sourceId + "\n" + canonical(headers) + "\n" + bodyBytes`.
 */
export const buildPreimage = (input: SignInput): Uint8Array => {
  const prefix = new TextEncoder().encode(`${PROTOCOL_DOMAIN}${NEWLINE}${input.sourceId}${NEWLINE}${canonicalHeaders(input.headers)}${NEWLINE}`);
  const out = new Uint8Array(prefix.byteLength + input.bodyBytes.byteLength);
  out.set(prefix, 0);
  out.set(input.bodyBytes, prefix.byteLength);
  return out;
};

/** `sha256(preimage)` — the 32 bytes Ed25519 actually signs. */
export const preimageDigest = (input: SignInput): Promise<Uint8Array> => sha256Bytes(buildPreimage(input));

const signDigest = async (digest: Uint8Array, privateKey: CryptoKey): Promise<string> =>
  `${SIGNATURE_PREFIX}${base64Encode(new Uint8Array(await subtle().sign(ED25519, privateKey, owned(digest))))}`;

/** Signs the preimage: `Ed25519.sign(key, sha256(preimage))`, rendered `ed25519:<base64>`. */
export const sign = async (input: SignInput, privateKey: CryptoKey): Promise<string> =>
  signDigest(await preimageDigest(input), privateKey);

/**
 * Signs a `rotate-key` message twice over the same preimage (both keys are inside it):
 * with the pinned key (`X-Cloudmap-Signature`) and with the new key (`X-Cloudmap-Signature-New`).
 */
export const signRotation = async (input: SignInput, pinnedKey: CryptoKey, newKey: CryptoKey): Promise<RotationSignatures> => {
  const digest = await preimageDigest(input);
  return { signature: await signDigest(digest, pinnedKey), signatureNew: await signDigest(digest, newKey) };
};

/** Generates an extractable Ed25519 key pair. */
export const generateKeyPair = async (): Promise<CryptoKeyPair> => {
  const pair = await subtle().generateKey(ED25519, true, ['sign', 'verify']);
  if (!('privateKey' in pair)) throw new CloudmapError(E_BAD_KEY, 'Ed25519 key generation did not return a key pair');
  return pair;
};

/** Raw 32-byte public key as base64 — the `X-Cloudmap-Public-Key` value. */
export const exportPublicKey = async (publicKey: CryptoKey): Promise<string> =>
  base64Encode(new Uint8Array(await subtle().exportKey('raw', publicKey)));

/** Imports a base64 raw Ed25519 public key for verification; throws `E_BAD_KEY` when malformed. */
export const importPublicKey = async (publicKeyBase64: string): Promise<CryptoKey> => {
  const raw = tryBase64Decode(publicKeyBase64);
  if (raw === undefined || raw.byteLength !== ED25519_PUBLIC_KEY_BYTES) {
    throw new CloudmapError(E_BAD_KEY, `Public key must be ${ED25519_PUBLIC_KEY_BYTES} raw Ed25519 bytes in base64`);
  }
  try {
    return await subtle().importKey('raw', owned(raw), ED25519, true, ['verify']);
  } catch (cause) {
    throw new CloudmapError(E_BAD_KEY, 'Public key is not a valid Ed25519 point', { cause });
  }
};

/** The 32-byte private seed as base64 (what `keygen --ci` prints and a Secret stores). */
export const exportPrivateKeySeed = async (privateKey: CryptoKey): Promise<string> => {
  const pkcs8 = new Uint8Array(await subtle().exportKey('pkcs8', privateKey));
  return base64Encode(pkcs8.subarray(pkcs8.byteLength - ED25519_SEED_BYTES));
};

/** Imports a base64 32-byte seed as a signing key; throws `E_BAD_KEY` when malformed. */
export const importPrivateKeySeed = async (seedBase64: string): Promise<CryptoKey> => {
  const seed = tryBase64Decode(seedBase64);
  if (seed === undefined || seed.byteLength !== ED25519_SEED_BYTES) {
    throw new CloudmapError(E_BAD_KEY, `Private seed must be ${ED25519_SEED_BYTES} bytes in base64`);
  }
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.byteLength + ED25519_SEED_BYTES);
  pkcs8.set(PKCS8_ED25519_PREFIX, 0);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.byteLength);
  try {
    return await subtle().importKey('pkcs8', pkcs8, ED25519, true, ['sign']);
  } catch (cause) {
    throw new CloudmapError(E_BAD_KEY, 'Private seed could not be imported as Ed25519', { cause });
  }
};

/** Derives the base64 raw public key of an extractable private key (JWK `x`). */
export const publicKeyFromPrivate = async (privateKey: CryptoKey): Promise<string> => {
  const jwk = await subtle().exportKey('jwk', privateKey);
  if (typeof jwk.x !== 'string') throw new CloudmapError(E_BAD_KEY, 'Private key JWK carries no public coordinate');
  return base64UrlToBase64(jwk.x);
};
