// SPDX-License-Identifier: MIT

/**
 * Defensive readers over recorded AWS responses.
 *
 * The provider never types an SDK response structurally: a response is JSON of
 * unknown shape (that is exactly what a recorded fixture is), and every field a
 * normaliser needs is read through one of the helpers below. A missing or
 * wrongly-typed field yields `undefined` / an empty list, never a throw, so an
 * API that grows or renames a member degrades to a thinner node instead of
 * failing a whole region.
 *
 * All helpers are pure and never mutate their input.
 */

/** An object of unknown shape, as returned by an AWS API. */
export type Json = Readonly<Record<string, unknown>>;

/** `true` for a plain object (not an array, not `null`). */
export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads `key` from `source`; `undefined` when absent. */
export const get = (source: unknown, key: string): unknown => (isObject(source) ? source[key] : undefined);

/**
 * Walks a dotted path (`DistributionList.NextMarker`).
 *
 * @param source - the value to walk from.
 * @param path - dot-separated member names; an empty path returns `source`.
 * @returns the value at `path`, or `undefined` when any step is missing.
 */
export const at = (source: unknown, path: string): unknown =>
  path === '' ? source : path.split('.').reduce<unknown>((value, key) => get(value, key), source);

/** The value at `path` when it is a non-empty string. */
export const readString = (source: unknown, path: string): string | undefined => {
  const value = at(source, path);
  return typeof value === 'string' && value !== '' ? value : undefined;
};

/** The value at `path` when it is a finite number. */
export const readNumber = (source: unknown, path: string): number | undefined => {
  const value = at(source, path);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** The value at `path` when it is a boolean. */
export const readBoolean = (source: unknown, path: string): boolean | undefined => {
  const value = at(source, path);
  return typeof value === 'boolean' ? value : undefined;
};

/** The value at `path` when it is an object. */
export const readObject = (source: unknown, path: string): Json | undefined => {
  const value = at(source, path);
  return isObject(value) ? value : undefined;
};

/** The object at `path`, or an empty object — for responses that wrap their payload. */
export const readWrapped = (source: unknown, path: string): Json => readObject(source, path) ?? Object.freeze({});

/** The array at `path`, or an empty array. */
export const readArray = (source: unknown, path: string): readonly unknown[] => {
  const value = at(source, path);
  return Array.isArray(value) ? value : [];
};

/** The objects of the array at `path`; non-object members are skipped. */
export const readObjects = (source: unknown, path: string): readonly Json[] =>
  readArray(source, path).filter(isObject);

/** The non-empty strings of the array at `path`; other members are skipped. */
export const readStrings = (source: unknown, path: string): readonly string[] =>
  readArray(source, path).filter((value): value is string => typeof value === 'string' && value !== '');

/** {@link readString} over several candidate paths, first hit wins. */
export const readFirstString = (source: unknown, paths: readonly string[]): string | undefined => {
  for (const path of paths) {
    const value = readString(source, path);
    if (value !== undefined) return value;
  }
  return undefined;
};

/** One entry of an AWS `[{ Key, Value }]` tag list. */
interface TagEntry {
  readonly key: string;
  readonly value: string;
}

const TAG_KEYS = Object.freeze(['Key', 'key', 'TagKey']);
const TAG_VALUES = Object.freeze(['Value', 'value', 'TagValue']);

const tagEntry = (item: Json): TagEntry | undefined => {
  const key = readFirstString(item, TAG_KEYS);
  if (key === undefined) return undefined;
  return { key, value: readFirstString(item, TAG_VALUES) ?? '' };
};

/**
 * Normalises the several tag shapes AWS uses into one string map:
 * `[{Key,Value}]` (EC2, ELB, RDS…), `[{key,value}]` (ECS, EKS list form) and the
 * plain `{ k: v }` map (Lambda, EKS, DynamoDB `Tags`).
 *
 * @param value - the tag collection as returned by the API.
 * @returns a frozen `Record<string, string>`; empty when nothing was readable.
 */
export const readTags = (value: unknown): Readonly<Record<string, string>> => {
  if (Array.isArray(value)) {
    const entries = value.filter(isObject).flatMap((item) => {
      const entry = tagEntry(item);
      return entry === undefined ? [] : [[entry.key, entry.value] as const];
    });
    return Object.freeze(Object.fromEntries(entries));
  }
  if (!isObject(value)) return Object.freeze({});
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return Object.freeze(Object.fromEntries(entries));
};

/** {@link readTags} applied to the first of `paths` that holds a tag collection. */
export const readTagsAt = (source: unknown, paths: readonly string[]): Readonly<Record<string, string>> => {
  for (const path of paths) {
    const tags = readTags(at(source, path));
    if (Object.keys(tags).length > 0) return tags;
  }
  return Object.freeze({});
};
