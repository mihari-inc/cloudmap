// SPDX-License-Identifier: MIT

/**
 * Agent identity: `agent.id` (= `X-Cloudmap-Agent`) IS the fingerprint of the agent's
 * public key, so it is derived, stable and unforgeable without the private key.
 */
import { base32Encode, sha256Bytes } from '../model/ids.js';
import { base64Decode } from './sign.js';

export const FINGERPRINT_GROUPS = 8;
export const FINGERPRINT_GROUP_LENGTH = 4;
/** Lower-case wire form: 8 groups of 4 base32 characters separated by `-`. */
export const FINGERPRINT_PATTERN = /^[a-z2-7]{4}(?:-[a-z2-7]{4}){7}$/;

const GROUP_SEPARATOR = '-';

const toRaw = (publicKey: string | Uint8Array): Uint8Array => (typeof publicKey === 'string' ? base64Decode(publicKey) : publicKey);

/**
 * `fingerprint(publicKey)` (normative): SHA-256 of the raw public key, RFC 4648 base32
 * lower-case, first 32 characters rendered as 8 groups of 4 separated by `-`
 * (`k7qm-3zxh-…`). Accepts the base64 header value or the raw bytes.
 * Async because SHA-256 comes from WebCrypto.
 */
export const fingerprint = async (publicKey: string | Uint8Array): Promise<string> => {
  const digest = base32Encode(await sha256Bytes(toRaw(publicKey)));
  return Array.from({ length: FINGERPRINT_GROUPS }, (_, i) =>
    digest.slice(i * FINGERPRINT_GROUP_LENGTH, (i + 1) * FINGERPRINT_GROUP_LENGTH),
  ).join(GROUP_SEPARATOR);
};

/** Upper-case rendering for terminals, NOTES and approval dialogs (`K7QM-3ZXH-…`). */
export const displayFingerprint = (value: string): string => value.toUpperCase();

/** Lower-cases a pasted fingerprint (display form → wire form). */
export const normalizeFingerprint = (value: string): string => value.trim().toLowerCase();

/** `true` when `value` is a well-formed fingerprint in either case. */
export const isFingerprint = (value: string): boolean => FINGERPRINT_PATTERN.test(normalizeFingerprint(value));
