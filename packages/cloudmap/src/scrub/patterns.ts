// SPDX-License-Identifier: MIT

/**
 * Secret-shaped string patterns, the Shannon-entropy rule and the sensitive
 * key-name rules of the scrub contract. Every check is a pure function of its
 * arguments; the tables are frozen.
 */

/** Replacement for a redacted string. */
export const REDACTED_MARKER = '[REDACTED]';

export interface SecretPattern {
  readonly id: string;
  readonly regex: RegExp;
}

/** Patterns that mark a whole string as secret. Ids are stable and appear in `Redaction.rule`. */
export const SECRET_PATTERNS: readonly SecretPattern[] = Object.freeze([
  { id: 'aws_access_key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'pem_block', regex: /-----BEGIN [A-Z ]+-----/ },
  { id: 'slack_token', regex: /\bxox[abopsr]-[A-Za-z0-9-]+/ },
  { id: 'github_token', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: 'gitlab_token', regex: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { id: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{35,}/ },
  { id: 'url_credentials', regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i },
  { id: 'jdbc_credentials', regex: /\bjdbc:[a-z0-9]+:\/\/\S*password=/i },
  { id: 'connection_string_key', regex: /\b(?:AccountKey|SharedAccessKey|SharedAccessSignature|sig)=[^;\s]{16,}/i },
  { id: 'bearer_token', regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i },
]);

/** Superset gate: a string that matches none of these fragments cannot match any pattern, so one test replaces ten. */
const SECRET_GATE = /AKIA|ASIA|-----BEGIN|xox[abopsr]-|gh[pousr]_|glpat-|AIza|:\/\/|jdbc:|(?:AccountKey|SharedAccessKey|SharedAccessSignature|sig)=|Bearer/i;

/** Id of the first secret pattern matching `value`, or `undefined`. */
export const findSecretPattern = (value: string): string | undefined =>
  SECRET_GATE.test(value) ? SECRET_PATTERNS.find((p) => p.regex.test(value))?.id : undefined;

/** Shannon entropy of a string in bits per character (0 for the empty string). */
export const shannonEntropy = (value: string): number => {
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const length = [...value].length;
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
};

/** Keys whose values are subject to the entropy rule. */
export const ENTROPY_KEY_PATTERN = /key|token|secret|pass|cred/i;
/** Values must be longer than this to be judged by entropy. */
export const ENTROPY_MIN_LENGTH = 20;
/** Bits per character above which a value under a credential-like key is redacted. */
export const ENTROPY_THRESHOLD = 4;
/** Resource identifiers routinely sit under `*Key*` fields (KmsKeyId, KMSKeyArn) and are never secrets. */
const ARN_PREFIX = /^arn:[a-z-]+:/;

/** `true` when `value` is long, high-entropy and sits under a credential-like key. */
export const isHighEntropySecret = (key: string | undefined, value: string): boolean =>
  key !== undefined &&
  ENTROPY_KEY_PATTERN.test(key) &&
  value.length > ENTROPY_MIN_LENGTH &&
  !ARN_PREFIX.test(value) &&
  shannonEntropy(value) > ENTROPY_THRESHOLD;

const KEY_CACHE_CAP = 20_000;
const normalizedKeys = new Map<string, string>();
const keyRules = new Map<string, string | undefined>();

/** Bounded memo: `compute` once per distinct key; the cache is cleared when it reaches the cap. */
const memoByKey = <T>(cache: Map<string, T>, key: string, compute: (key: string) => T): T => {
  if (cache.has(key)) return cache.get(key) as T;
  const result = compute(key);
  if (cache.size >= KEY_CACHE_CAP) cache.clear();
  cache.set(key, result);
  return result;
};

/**
 * Lower-case a key and strip `_`, `-` and whitespace so `UserData`, `user_data`
 * and `user-data` compare equal. Results are memoised (keys repeat across
 * thousands of resources); the cache is bounded and invisible to callers.
 */
export const normalizeKey = (key: string): string => memoByKey(normalizedKeys, key, (k) => k.toLowerCase().replace(/[-_\s]/g, ''));

const USER_DATA_KEYS: ReadonlySet<string> = new Set(['userdata', 'userdatabase64', 'customdata', 'metadatastartupscript', 'cloudinit']);
const PREFIX_RULES: readonly (readonly [prefix: string, rule: string])[] = Object.freeze([
  ['connectionstring', 'connection_string'],
  ['privatekey', 'private_key'],
]);
const CONTAINS_RULES: readonly (readonly [fragment: string, rule: string])[] = Object.freeze([
  ['password', 'password'],
  ['passwd', 'password'],
  ['secret', 'secret'],
  ['token', 'token'],
]);

/**
 * The sensitive-key rule a key name triggers (`user_data`, `connection_string`,
 * `private_key`, `password`, `secret`, `token`), or `undefined` when the key is
 * not sensitive by name.
 */
export const sensitiveKeyRule = (key: string): string | undefined => memoByKey(keyRules, key, computeKeyRule);

const computeKeyRule = (key: string): string | undefined => {
  const n = normalizeKey(key);
  if (USER_DATA_KEYS.has(n)) return 'user_data';
  const byPrefix = PREFIX_RULES.find(([prefix]) => n.startsWith(prefix));
  if (byPrefix !== undefined) return byPrefix[1];
  return CONTAINS_RULES.find(([fragment]) => n.includes(fragment))?.[1];
};

/**
 * `true` when `key` holds environment variables: `env` / `environment` anywhere,
 * or `variables` directly under `environment` (Lambda `Environment.Variables`).
 */
export const isEnvContainer = (key: string, parentKey: string | undefined): boolean => {
  const n = normalizeKey(key);
  if (n === 'env' || n === 'environment') return true;
  return n === 'variables' && parentKey !== undefined && normalizeKey(parentKey) === 'environment';
};
