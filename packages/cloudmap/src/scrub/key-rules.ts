// SPDX-License-Identifier: MIT

/**
 * Pass 2 of scrub: environment-variable values are replaced by the marker
 * (names survive) and keys that are sensitive by name (`user_data`,
 * `*password*`, `*secret*`, `*token*`, `connection_string*`, `private_key*`)
 * are dropped — unless the allowlist explicitly reaches into them, in which
 * case only the allowlisted descendants survive.
 */
import type { RawAllowlistRule } from './allowlist-types.js';
import { protectsNormalized } from './allowlist.js';
import { REDACTED_MARKER, isEnvContainer, normalizeKey, sensitiveKeyRule } from './patterns.js';
import type { Redaction, Step } from './tree.js';
import { childPath, indexPath, isPlainObject, mapObject, rebuildArray, rebuildObject, unchanged } from './tree.js';

const envValue = (path: string): Redaction => ({ path, reason: 'env_value', rule: 'environment' });
const isScalar = (value: unknown): boolean => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

/** Replace the scalar leaves of an environment map with the marker; recurse into nested maps. */
const redactEnvMap = (value: unknown, path: string): Step => {
  if (isScalar(value)) return { value: REDACTED_MARKER, redactions: [envValue(path)] };
  if (Array.isArray(value)) return rebuildArray(value, (item, i) => redactEnvMap(item, indexPath(path, i)));
  if (isPlainObject(value)) return mapObject(value, (key, child) => redactEnvMap(child, childPath(path, key)));
  return unchanged(value);
};

/** `[{ name, value }]` lists: redact `value` only, so `name` and `valueFrom` references stay. */
const redactEnvList = (list: readonly unknown[], path: string): Step =>
  rebuildArray(list, (item, i) => {
    if (!isPlainObject(item) || !Object.prototype.hasOwnProperty.call(item, 'value')) return unchanged(item);
    const at = childPath(indexPath(path, i), 'value');
    return { value: { ...item, value: REDACTED_MARKER }, redactions: [envValue(at)] };
  });

const redactEnvValues = (value: unknown, path: string): Step =>
  Array.isArray(value) ? redactEnvList(value, path) : redactEnvMap(value, path);

interface Frame {
  readonly rule: RawAllowlistRule | undefined;
  readonly path: string;
  /** Normalised path segments (`normalizeKey` for keys, `[]` for array steps) for allowlist matching. */
  readonly segments: readonly string[];
  readonly parentKey: string | undefined;
  /** Rule of the nearest sensitive-named ancestor kept because the allowlist reaches into it. */
  readonly inherited: string | undefined;
  /** Inside an environment container whose values are already redacted. */
  readonly inEnv: boolean;
}

const isContainer = (value: unknown): boolean => Array.isArray(value) || isPlainObject(value);

const walk = (value: unknown, frame: Frame): Step => {
  if (Array.isArray(value)) {
    return rebuildArray(value, (item, i) => walk(item, { ...frame, path: indexPath(frame.path, i), segments: [...frame.segments, '[]'] }));
  }
  if (!isPlainObject(value)) return unchanged(value);
  return rebuildObject(value, (key, child) => {
    const segments = [...frame.segments, normalizeKey(key)];
    const path = childPath(frame.path, key);
    const rule = sensitiveKeyRule(key) ?? frame.inherited;
    if (rule !== undefined && !protectsNormalized(frame.rule, segments)) return { drop: { path, reason: 'sensitive_key', rule } };
    const isEnv = !frame.inEnv && isContainer(child) && isEnvContainer(key, frame.parentKey);
    const env = isEnv ? redactEnvValues(child, path) : unchanged(child);
    const inner = walk(env.value, { rule: frame.rule, path, segments, parentKey: key, inherited: rule, inEnv: frame.inEnv || isEnv });
    return { keep: { value: inner.value, redactions: [...env.redactions, ...inner.redactions] } };
  });
};

/** Apply the sensitive-key and environment-variable rules to a raw value. */
export const applyKeyRules = (raw: unknown, rule: RawAllowlistRule | undefined): Step =>
  walk(raw, { rule, path: '', segments: [], parentKey: undefined, inherited: undefined, inEnv: false });
