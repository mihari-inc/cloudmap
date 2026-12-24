// SPDX-License-Identifier: MIT

/**
 * Per-type raw allowlist: lookup, positive filtering and the refinements
 * (`keysOnly`, `keyPrefixes`). Everything not listed for a type is dropped;
 * a type without a rule keeps nothing.
 */
import { typeKeyOf } from '../model/ids.js';
import type { ProviderId } from '../model/resource.js';
import { AWS_RAW_ALLOWLIST } from './allowlist-aws.js';
import { K8S_RAW_ALLOWLIST } from './allowlist-k8s.js';
import { KEEP_ALL, type RawAllowlist, type RawAllowlistRule } from './allowlist-types.js';
import { REDACTED_MARKER, normalizeKey } from './patterns.js';
import { type JsonObject, childPath, indexPath, isPlainObject } from './tree.js';

export { KEEP_ALL } from './allowlist-types.js';
export type { RawAllowlist, RawAllowlistRule } from './allowlist-types.js';
export { K8S_ANNOTATION_PREFIXES } from './allowlist-k8s.js';

/** The built-in allowlist: AWS + synthetic types and the Kubernetes pruning table. */
export const DEFAULT_RAW_ALLOWLIST: RawAllowlist = Object.freeze({ ...AWS_RAW_ALLOWLIST, ...K8S_RAW_ALLOWLIST });

/** A new allowlist where the rules of `extra` replace those of `base` per type. */
export const mergeAllowlist = (base: RawAllowlist, extra: RawAllowlist): RawAllowlist => Object.freeze({ ...base, ...extra });

const findRule = (allowlist: RawAllowlist, key: string): RawAllowlistRule | undefined => {
  if (Object.prototype.hasOwnProperty.call(allowlist, key)) return allowlist[key];
  const lower = key.toLowerCase();
  const match = Object.keys(allowlist).find((k) => k.toLowerCase() === lower);
  return match === undefined ? undefined : allowlist[match];
};

/** The rule for a resource type: by version-less type key first, then by verbatim type; case-insensitive. */
export const lookupAllowlistRule = (allowlist: RawAllowlist, provider: ProviderId, type: string): RawAllowlistRule | undefined =>
  findRule(allowlist, typeKeyOf(provider, type)) ?? findRule(allowlist, type);

const ARRAY_SEGMENT = '[]';
type Segments = readonly string[];

const normalizeSegment = (segment: string): string => (segment === ARRAY_SEGMENT ? segment : normalizeKey(segment));

/** `containerDefinitions[].secrets[].valueFrom` → `['containerdefinitions', '[]', 'secrets', '[]', 'valuefrom']`. */
const splitPath = (path: string): Segments =>
  path.split('.').flatMap((token) => {
    const arrays = token.match(/\[\]/g)?.length ?? 0;
    const key = token.slice(0, token.length - arrays * ARRAY_SEGMENT.length);
    return [...(key === '' ? [] : [normalizeSegment(key)]), ...Array<string>(arrays).fill(ARRAY_SEGMENT)];
  });

const splitEntries = new WeakMap<RawAllowlistRule, readonly Segments[]>();

/** Split `keep` entries of a rule once per rule object (rules are immutable, so the cache is invisible to callers). */
const keepEntries = (rule: RawAllowlistRule | undefined): readonly Segments[] => {
  if (rule === undefined) return [];
  const cached = splitEntries.get(rule);
  if (cached !== undefined) return cached;
  const entries = rule.keep.filter((entry) => entry !== KEEP_ALL).map(splitPath);
  splitEntries.set(rule, entries);
  return entries;
};

/**
 * `true` when the allowlist names `segments` exactly or reaches deeper into it —
 * the operator's explicit decision to keep that field. Segments use `[]` for
 * array steps. `*` never protects anything.
 */
export const allowlistProtects = (rule: RawAllowlistRule | undefined, segments: Segments): boolean =>
  protectsNormalized(rule, segments.map(normalizeSegment));

/** {@link allowlistProtects} for segments that are already normalised (`normalizeKey` / `[]`). */
export const protectsNormalized = (rule: RawAllowlistRule | undefined, normalized: Segments): boolean =>
  keepEntries(rule).some((entry) => entry.length >= normalized.length && normalized.every((seg, i) => entry[i] === seg));

interface Filtered {
  readonly kept: boolean;
  readonly value?: unknown;
  readonly dropped: readonly string[];
}

const notKept = (path: string): Filtered => ({ kept: false, dropped: [path] });

const filterObject = (object: JsonObject, entries: readonly Segments[], depth: number, path: string): Filtered => {
  const results = Object.entries(object).map(([key, value]) => {
    const normalized = normalizeKey(key);
    const matching = entries.filter((entry) => entry[depth] === normalized);
    return { key, result: filterChild(value, matching, depth + 1, childPath(path, key)) };
  });
  return {
    kept: true,
    value: Object.fromEntries(results.flatMap(({ key, result }) => (result.kept ? [[key, result.value] as const] : []))),
    dropped: results.flatMap(({ result }) => result.dropped),
  };
};

const filterArray = (array: readonly unknown[], entries: readonly Segments[], depth: number, path: string): Filtered => {
  const matching = entries.filter((entry) => entry[depth] === ARRAY_SEGMENT);
  if (matching.length === 0) return notKept(path);
  const results = array.map((value, i) => filterChild(value, matching, depth + 1, indexPath(path, i)));
  return { kept: true, value: results.flatMap((r) => (r.kept ? [r.value] : [])), dropped: results.flatMap((r) => r.dropped) };
};

/** `entries` all match the path up to `depth - 1`; a value is kept whole when one of them ends here. */
const filterChild = (value: unknown, entries: readonly Segments[], depth: number, path: string): Filtered => {
  if (entries.length === 0) return notKept(path);
  if (entries.some((entry) => entry.length === depth)) return { kept: true, value, dropped: [] };
  if (isPlainObject(value)) return filterObject(value, entries, depth, path);
  if (Array.isArray(value)) return filterArray(value, entries, depth, path);
  return notKept(path);
};

type MapTransform = (object: JsonObject, path: string) => { readonly value: JsonObject; readonly dropped: readonly string[] };

/** Apply `transform` to the object(s) at `segments`; anything that does not match the shape is left untouched. */
const transformAt = (value: unknown, segments: Segments, depth: number, path: string, transform: MapTransform): Filtered => {
  if (depth === segments.length) return isPlainObject(value) ? { kept: true, ...transform(value, path) } : { kept: true, value, dropped: [] };
  const segment = segments[depth];
  if (segment === ARRAY_SEGMENT && Array.isArray(value)) {
    const results = value.map((item, i) => transformAt(item, segments, depth + 1, indexPath(path, i), transform));
    return { kept: true, value: results.map((r) => r.value), dropped: results.flatMap((r) => r.dropped) };
  }
  if (segment !== ARRAY_SEGMENT && isPlainObject(value)) {
    const results = Object.entries(value).map(([key, child]) =>
      normalizeKey(key) === segment ? { key, result: transformAt(child, segments, depth + 1, childPath(path, key), transform) } : { key, result: { kept: true, value: child, dropped: [] } },
    );
    return { kept: true, value: Object.fromEntries(results.map(({ key, result }) => [key, result.value])), dropped: results.flatMap(({ result }) => result.dropped) };
  }
  return { kept: true, value, dropped: [] };
};

const keepPrefixed = (prefixes: readonly string[]): MapTransform => (object, path) => ({
  value: Object.fromEntries(Object.entries(object).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix)))),
  dropped: Object.keys(object).filter((key) => !prefixes.some((prefix) => key.startsWith(prefix))).map((key) => childPath(path, key)),
});

const keysOnly: MapTransform = (object, path) => ({
  value: Object.fromEntries(Object.keys(object).map((key) => [key, REDACTED_MARKER])),
  dropped: Object.keys(object).map((key) => childPath(path, key)),
});

/**
 * Apply one rule to a raw value: keep the listed paths (or everything for `*`),
 * then the `keyPrefixes` and `keysOnly` refinements. Returns the new value and
 * the dotted paths that were dropped (`''` when the root itself was dropped,
 * in which case the value is `null`).
 */
export const applyAllowlist = (value: unknown, rule: RawAllowlistRule): { readonly value: unknown; readonly dropped: readonly string[] } => {
  const entries = keepEntries(rule);
  const base: Filtered = rule.keep.includes(KEEP_ALL)
    ? { kept: true, value, dropped: [] }
    : isPlainObject(value)
      ? filterObject(value, entries, 0, '')
      : filterChild(value, entries, 0, '');
  const refinements: readonly (readonly [string, MapTransform])[] = [
    ...Object.entries(rule.keyPrefixes ?? {}).map(([path, prefixes]) => [path, keepPrefixed(prefixes)] as const),
    ...(rule.keysOnly ?? []).map((path) => [path, keysOnly] as const),
  ];
  const refined = refinements.reduce<Filtered>(
    (acc, [path, transform]) => {
      const result = transformAt(acc.value, splitPath(path), 0, '', transform);
      return { kept: true, value: result.value, dropped: [...acc.dropped, ...result.dropped] };
    },
    { kept: true, value: base.kept ? base.value : null, dropped: base.dropped },
  );
  return { value: refined.value, dropped: refined.dropped };
};
