// SPDX-License-Identifier: MIT

/**
 * Narrowing helpers over the untyped JSON the Kubernetes API returns.
 *
 * Kubernetes objects reach this package as plain JSON: an informer hands back
 * whatever the API server sent, including fields this build has never heard of.
 * Every accessor here is total — it answers `undefined` (or an empty
 * collection) instead of throwing — so an unexpected shape degrades a single
 * field rather than failing a whole collection. Nothing mutates its input.
 */

/** A JSON object whose members are not statically known. */
export type JsonRecord = { readonly [key: string]: unknown };

/** `true` for a plain object (arrays and `null` are not records). */
export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The value as a string, or `undefined` when it is anything else. */
export const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The value as a finite number, or `undefined`. */
export const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** The value as a boolean, or `undefined`. */
export const asBoolean = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

/** The value as a record, or `undefined`. */
export const asRecord = (value: unknown): JsonRecord | undefined => (isRecord(value) ? value : undefined);

/** The value as an array; a non-array is an empty array, never an error. */
export const asArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The array elements that are records; other elements are skipped. */
export const asRecords = (value: unknown): readonly JsonRecord[] => asArray(value).filter(isRecord);

const step = (cursor: unknown, segment: string): unknown =>
  Array.isArray(cursor) ? cursor[Number(segment)] : asRecord(cursor)?.[segment];

/**
 * The value at a dotted path, or `undefined`. A numeric segment indexes an
 * array (`spec.containers.0.image`), so a path never needs a second syntax.
 */
export const at = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>(step, value);

/** {@link at} narrowed to a string. */
export const stringAt = (value: unknown, path: string): string | undefined => asString(at(value, path));

/** {@link at} narrowed to a number. */
export const numberAt = (value: unknown, path: string): number | undefined => asNumber(at(value, path));

/** {@link at} narrowed to a boolean. */
export const boolAt = (value: unknown, path: string): boolean | undefined => asBoolean(at(value, path));

/** {@link at} narrowed to a record. */
export const recordAt = (value: unknown, path: string): JsonRecord | undefined => asRecord(at(value, path));

/** {@link at} narrowed to an array of records. */
export const recordsAt = (value: unknown, path: string): readonly JsonRecord[] => asRecords(at(value, path));

/** A `Record<string, string>` keeping only the entries whose value is a string (labels, annotations). */
export const stringMap = (value: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(asRecord(value) ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

/** `T` with every member additionally allowed to be `undefined`: the input shape {@link compact} accepts. */
export type WithUndefined<T> = { readonly [K in keyof T]: T[K] | undefined };

/**
 * A new object without the members whose value is `undefined`, so a literal
 * built from optional lookups satisfies an interface under
 * `exactOptionalPropertyTypes`. Always call it with an explicit type argument.
 */
export const compact = <T extends object>(value: WithUndefined<T>): T =>
  Object.fromEntries(Object.entries(value).filter((entry) => entry[1] !== undefined)) as T;
