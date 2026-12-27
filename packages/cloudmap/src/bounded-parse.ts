// SPDX-License-Identifier: MIT

/**
 * Validation of a document somebody else wrote.
 *
 * zod keeps one issue object per problem, with no cap of its own: one megabyte of zeros
 * becomes half a million issues and a quarter of a gigabyte of heap
 * (GHSA-mrhx-c7xc-m3w5). Its `validate()` goes on too, past a value that breaks a rule. A
 * large document is therefore first read piece by piece along its schema, up to
 * {@link MAX_LISTED_ISSUES}; zod reads it whole only when it has fewer. No document is
 * refused for its size.
 */
import { z } from 'zod';

import { isPlainObject } from './scrub/tree.js';

/** Values, those of every level counted, of a piece handed to zod whole. One value can have an issue per field it lacks. */
const MAX_PIECE_VALUES = 1_000;

/** Issues listed of a refused document; there may be more. */
export const MAX_LISTED_ISSUES = 1_000;

type Issue = z.core.$ZodIssue;
type Issues = Generator<Issue, void, undefined>;

/** What a caller reads of a zod result: the document, or the issues found. */
type BoundedParse<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: readonly Issue[] } };

/** How many values a JSON value holds; the count stops past a piece. No recursion: its depth is the sender's choice too. */
const sizeOf = (input: unknown): number => {
  if (typeof input !== 'object' || input === null) return 0;
  const unread: object[] = [input];
  let held = 0;
  for (let value = unread.pop(); value !== undefined; value = unread.pop()) {
    const names = Array.isArray(value) ? [] : Object.keys(value);
    held += Array.isArray(value) ? value.length : names.length;
    if (held > MAX_PIECE_VALUES) break;
    const children: readonly unknown[] = Array.isArray(value) ? value : names.map((name) => (value as Readonly<Record<string, unknown>>)[name]);
    for (const child of children) if (typeof child === 'object' && child !== null) unread.push(child);
  }
  return held;
};

const isPiece = (input: unknown): boolean => sizeOf(input) <= MAX_PIECE_VALUES;

/** Where to cut a long list: each `[start, end)` is a piece, or one entry too large to be one. */
function* runsOf(entries: readonly unknown[]): Generator<readonly [number, number], void, undefined> {
  let start = 0;
  let held = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const size = 1 + sizeOf(entries[index]);
    if (index > start && held + size > MAX_PIECE_VALUES) {
      yield [start, index];
      start = index;
      held = 0;
    }
    held += size;
  }
  yield [start, entries.length];
}

const wholeIssues = (schema: z.core.$ZodType, value: unknown): readonly Issue[] => z.safeParse(schema, value).error?.issues ?? [];

function* issuesUnder(key: string | number, issues: Issues): Issues {
  for (const issue of issues) yield { ...issue, path: [key, ...issue.path] };
}

function* listIssues({ element }: z.ZodArray, entries: readonly unknown[]): Issues {
  const run = z.array(element);
  for (const [start, end] of runsOf(entries)) {
    if (end - start === 1) yield* issuesUnder(start, issuesIn(element, entries[start]));
    else for (const issue of wholeIssues(run, entries.slice(start, end))) yield { ...issue, path: [start + Number(issue.path[0]), ...issue.path.slice(1)] };
  }
}

/** Keys and values are checked as two lists first: zod is several times slower on the map itself, and its size is the sender's choice. */
function* mapIssues(schema: z.ZodRecord, map: Readonly<Record<string, unknown>>): Issues {
  const names = Object.keys(map);
  const values = names.map((name) => map[name]);
  const [allNames, allValues] = [z.array(schema.keyType), z.array(schema.valueType)];
  for (const [start, end] of runsOf(values)) {
    const run = names.slice(start, end);
    if (allNames.safeParse(run).success && allValues.safeParse(values.slice(start, end)).success) continue;
    yield* wholeIssues(schema, Object.fromEntries(run.map((name) => [name, map[name]])));
  }
}

/**
 * The issues of the pieces of a value, each found when it is asked for. One value of a map
 * is read whole, and a large union is left to the last read: a snapshot, an envelope and a
 * blueprint put no list in them.
 */
function* issuesIn(schema: z.core.$ZodType, value: unknown): Issues {
  if (isPiece(value)) yield* wholeIssues(schema, value);
  else if (schema instanceof z.ZodOptional) yield* issuesIn(schema.unwrap(), value);
  else if (schema instanceof z.ZodArray && Array.isArray(value)) yield* listIssues(schema, value);
  else if (schema instanceof z.ZodRecord && isPlainObject(value)) yield* mapIssues(schema, value);
  else if (schema instanceof z.ZodObject && isPlainObject(value)) {
    for (const [name, field] of Object.entries(schema.shape)) yield* issuesUnder(name, issuesIn(field, value[name]));
  }
}

const firstIssues = (issues: Issues): readonly Issue[] => {
  const listed: Issue[] = [];
  for (const issue of issues) {
    listed.push(issue);
    if (listed.length === MAX_LISTED_ISSUES) break;
  }
  return listed;
};

/**
 * `schema.safeParse(input)`, at a cost a hostile `input` cannot grow at will. Lists the
 * first {@link MAX_LISTED_ISSUES} issues at most.
 */
export const boundedSafeParse = <S extends z.ZodObject>(schema: S, input: unknown): BoundedParse<z.infer<S>> => {
  const found = isPiece(input) ? [] : firstIssues(issuesIn(schema, input));
  if (found.length === MAX_LISTED_ISSUES) return { success: false, error: { issues: found } };
  const result = schema.safeParse(input);
  return result.success
    ? { success: true, data: result.data }
    : { success: false, error: { issues: result.error.issues.slice(0, MAX_LISTED_ISSUES) } };
};

/** What a message says after the first `shown` issues of a list. A full list may lack some: the number is then a minimum. */
export const issuesLeft = (listed: number, shown: number): string => {
  if (listed <= shown) return '';
  return listed < MAX_LISTED_ISSUES ? ` (+${listed - shown} more)` : ` (+${listed - shown} or more)`;
};
