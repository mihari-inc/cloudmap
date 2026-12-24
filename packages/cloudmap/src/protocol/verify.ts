// SPDX-License-Identifier: MIT

/**
 * Verification side of the wire contract. Never throws on untrusted input: every
 * failure is a boolean `false` or a typed reason a server maps to its error codes.
 */
import { fingerprint } from './fingerprint.js';
import { ED25519_SIGNATURE_BYTES, SIGNATURE_PREFIX, importPublicKey, preimageDigest, tryBase64Decode } from './sign.js';
import type { RotationSignatures, SignInput } from './sign.js';

const ED25519 = { name: 'Ed25519' } as const;
const ROTATE_KEY = 'rotate-key';

/**
 * Why a verification failed, in check order: the header key must be the pinned key
 * (no cryptography runs otherwise), the agent id must be the fingerprint of that
 * key, the signature must be well-formed, then the Ed25519 check itself.
 */
export type VerifyFailure =
  | 'KEY_MISMATCH'
  | 'AGENT_ID_MISMATCH'
  | 'MALFORMED_SIGNATURE'
  | 'BAD_SIGNATURE'
  | 'NOT_ROTATE_KEY'
  | 'MISSING_NEW_KEY'
  | 'BAD_SIGNATURE_NEW';

export type VerifyResult = { readonly ok: true } | { readonly ok: false; readonly reason: VerifyFailure };

const fail = (reason: VerifyFailure): VerifyResult => ({ ok: false, reason });
const OK: VerifyResult = { ok: true };

/** Decodes `ed25519:<base64>` into its 64 raw bytes; `undefined` when malformed. */
export const parseSignature = (signature: string): Uint8Array | undefined => {
  if (!signature.startsWith(SIGNATURE_PREFIX)) return undefined;
  const raw = tryBase64Decode(signature.slice(SIGNATURE_PREFIX.length));
  return raw !== undefined && raw.byteLength === ED25519_SIGNATURE_BYTES ? raw : undefined;
};

const verifyDigest = async (digest: Uint8Array, signature: Uint8Array, publicKey: string): Promise<boolean> => {
  try {
    const key = await importPublicKey(publicKey);
    return await globalThis.crypto.subtle.verify(ED25519, key, new Uint8Array(signature), new Uint8Array(digest));
  } catch {
    return false;
  }
};

/**
 * Verifies `signature` over the preimage of `input` with the pinned `publicKey`,
 * reporting the first failed check. `false` also when `headers.publicKey !== publicKey`
 * or `headers.agent !== fingerprint(publicKey)`.
 */
export const verifyDetailed = async (input: SignInput, signature: string, publicKey: string): Promise<VerifyResult> => {
  if (input.headers.publicKey !== publicKey) return fail('KEY_MISMATCH');
  if (input.headers.agent !== (await fingerprint(publicKey))) return fail('AGENT_ID_MISMATCH');
  const raw = parseSignature(signature);
  if (raw === undefined) return fail('MALFORMED_SIGNATURE');
  return (await verifyDigest(await preimageDigest(input), raw, publicKey)) ? OK : fail('BAD_SIGNATURE');
};

/** Boolean form of {@link verifyDetailed}. */
export const verify = async (input: SignInput, signature: string, publicKey: string): Promise<boolean> =>
  (await verifyDetailed(input, signature, publicKey)).ok;

/**
 * Verifies a `rotate-key` message: the pinned-key signature through {@link verifyDetailed}
 * and `signatureNew` under `headers.publicKeyNew` over the very same preimage.
 * A server accepts the rotation only when this is `ok`.
 */
export const verifyRotationDetailed = async (
  input: SignInput,
  signatures: RotationSignatures,
  pinnedPublicKey: string,
): Promise<VerifyResult> => {
  if (input.headers.kind !== ROTATE_KEY) return fail('NOT_ROTATE_KEY');
  const publicKeyNew = input.headers.publicKeyNew;
  if (publicKeyNew === undefined || publicKeyNew === '') return fail('MISSING_NEW_KEY');
  const pinned = await verifyDetailed(input, signatures.signature, pinnedPublicKey);
  if (!pinned.ok) return pinned;
  const rawNew = parseSignature(signatures.signatureNew);
  if (rawNew === undefined) return fail('MALFORMED_SIGNATURE');
  return (await verifyDigest(await preimageDigest(input), rawNew, publicKeyNew)) ? OK : fail('BAD_SIGNATURE_NEW');
};

/** Boolean form of {@link verifyRotationDetailed}. */
export const verifyRotation = async (input: SignInput, signatures: RotationSignatures, pinnedPublicKey: string): Promise<boolean> =>
  (await verifyRotationDetailed(input, signatures, pinnedPublicKey)).ok;
