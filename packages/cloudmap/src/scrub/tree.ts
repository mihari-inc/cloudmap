// SPDX-License-Identifier: MIT

/** Small immutable helpers shared by the scrub passes. */

/** Why a value was removed or replaced. */
export type RedactionReason =
  | 'sensitive_path'
  | 'sensitive_key'
  | 'env_value'
  | 'not_allowlisted'
  | 'secret_pattern'
  | 'high_entropy'
  | 'raw_cap';

/** One removal or replacement. Paths name keys and indexes only — never values. */
export interface Redaction {
  /** Dotted path inside the scrubbed value (`containerDefinitions[0].environment`); `''` is the root. */
  readonly path: string;
  readonly reason: RedactionReason;
  /** The rule that fired: a secret-pattern id, a sensitive-key rule, `allowlist`, `option`, `entropy` … */
  readonly rule: string;
  /** Set by `scrubResource` / `scrub`. */
  readonly resourceId?: string;
  /** Which resource field the path is relative to. Set by `scrubResource` / `scrub` and by the IaC normaliser. */
  readonly field?: 'raw' | 'tags' | 'network' | 'state';
}

/** Result of one scrub pass over a value. */
export interface Step {
  readonly value: unknown;
  readonly redactions: readonly Redaction[];
}

export type JsonObject = Readonly<Record<string, unknown>>;

export const isPlainObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const childPath = (path: string, key: string): string => (path === '' ? key : `${path}.${key}`);
export const indexPath = (path: string, index: number): string => `${path}[${index}]`;

/** A copy of `object` without `key`. */
export const omitKey = (object: JsonObject, key: string): JsonObject =>
  Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));

/** A copy of `array` with `index` replaced by `value`. */
export const withIndex = (array: readonly unknown[], index: number, value: unknown): readonly unknown[] =>
  array.map((item, i) => (i === index ? value : item));

export const unchanged = (value: unknown): Step => ({ value, redactions: [] });

/** Outcome of visiting one object entry: keep it (with its step) or drop it (with the redaction that says why). */
export type EntryVisit = { readonly keep: Step } | { readonly drop: Redaction };

/** Rebuild an object from per-entry visits, dropping the entries the visitor drops. */
export const rebuildObject = (object: JsonObject, visit: (key: string, value: unknown) => EntryVisit): Step => {
  const entries = Object.entries(object).map(([key, value]) => ({ key, visit: visit(key, value) }));
  const value = Object.fromEntries(entries.flatMap(({ key, visit: v }) => ('keep' in v ? [[key, v.keep.value] as const] : [])));
  const redactions = entries.flatMap(({ visit: v }) => ('keep' in v ? v.keep.redactions : [v.drop]));
  return { value, redactions };
};

/** Rebuild an object from per-entry steps (entries are never removed by this helper). */
export const mapObject = (object: JsonObject, visit: (key: string, value: unknown) => Step): Step => {
  const entries = Object.entries(object).map(([key, value]) => ({ key, step: visit(key, value) }));
  return {
    value: Object.fromEntries(entries.map(({ key, step }) => [key, step.value])),
    redactions: entries.flatMap(({ step }) => step.redactions),
  };
};

/** Rebuild an array from per-element steps (elements are never removed by this helper). */
export const rebuildArray = (array: readonly unknown[], visit: (value: unknown, index: number) => Step): Step => {
  const steps = array.map(visit);
  return { value: steps.map((step) => step.value), redactions: steps.flatMap((step) => step.redactions) };
};
