// SPDX-License-Identifier: MIT

/**
 * Pass 3 of scrub: every string leaf is checked against the secret patterns
 * and, under credential-like keys, the entropy rule. A match replaces the
 * whole string with the marker. Strings inside arrays are judged by the
 * nearest object key.
 */
import { REDACTED_MARKER, findSecretPattern, isHighEntropySecret } from './patterns.js';
import type { Step } from './tree.js';
import { childPath, indexPath, isPlainObject, mapObject, rebuildArray, unchanged } from './tree.js';

/** No secret pattern matches fewer characters than this (`xoxb-1`), so shorter strings skip the regex table. */
const MIN_SECRET_LENGTH = 6;

const redactString = (value: string, path: string, key: string | undefined): Step => {
  if (value.length < MIN_SECRET_LENGTH) return unchanged(value);
  const pattern = findSecretPattern(value);
  if (pattern !== undefined) return { value: REDACTED_MARKER, redactions: [{ path, reason: 'secret_pattern', rule: pattern }] };
  if (isHighEntropySecret(key, value)) return { value: REDACTED_MARKER, redactions: [{ path, reason: 'high_entropy', rule: 'entropy' }] };
  return unchanged(value);
};

/** Redact secret-shaped strings anywhere under `value`; `key` is the object key `value` sits under. */
export const redactStrings = (value: unknown, path: string, key: string | undefined): Step => {
  if (typeof value === 'string') return redactString(value, path, key);
  if (Array.isArray(value)) return rebuildArray(value, (item, i) => redactStrings(item, indexPath(path, i), key));
  if (isPlainObject(value)) return mapObject(value, (k, child) => redactStrings(child, childPath(path, k), k));
  return unchanged(value);
};
