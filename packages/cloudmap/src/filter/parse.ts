// SPDX-License-Identifier: MIT

/**
 * Recursive-descent parser of the filter grammar (see `docs/filter-grammar.md`).
 *
 *   expression := or
 *   or         := and ( OR and )*
 *   and        := not ( AND? not )*          -- juxtaposition is an implicit AND
 *   not        := NOT not | primary
 *   primary    := '(' or ')' | term
 *   term       := field op value | 'tag' ':' key op value | word | quoted
 *
 * Precedence: NOT binds tighter than AND, AND tighter than OR. Every parse
 * function is pure: it takes the input and a position and returns the node
 * with the position after it; failures raise a private exception that
 * {@link parseFilter} converts into a result carrying the offset.
 */
import { CloudmapError } from '../errors.js';
import {
  E_FILTER_SYNTAX,
  FILTER_OPS,
  type FilterNode,
  type FilterOp,
  type FilterParseResult,
  type FilterSyntaxError,
  TAG_FIELD_PREFIX,
} from './grammar.js';
import { filterRegexRejection } from './regex-safety.js';

interface Step<T> {
  readonly value: T;
  readonly pos: number;
}

class SyntaxFailure extends Error {
  readonly position: number;

  constructor(message: string, position: number) {
    super(message);
    this.position = position;
  }
}

const fail = (message: string, position: number): never => {
  throw new SyntaxFailure(message, position);
};

const WHITESPACE = /\s/;
const OPERATOR_CHARS = new Set(['=', '!', '<', '>', ':', '~']);
const QUOTES = new Set(['"', "'"]);
const isWordChar = (ch: string): boolean =>
  !WHITESPACE.test(ch) && ch !== '(' && ch !== ')' && !QUOTES.has(ch) && !OPERATOR_CHARS.has(ch);

const skipWs = (s: string, i: number): number => {
  let j = i;
  while (j < s.length && WHITESPACE.test(s.charAt(j))) j += 1;
  return j;
};

const readWord = (s: string, i: number): Step<string> | undefined => {
  let j = i;
  while (j < s.length && isWordChar(s.charAt(j))) j += 1;
  return j > i ? { value: s.slice(i, j), pos: j } : undefined;
};

/** Position after the keyword `kw` when it is the word at `i`, else `undefined`. */
const keywordAt = (s: string, i: number, kw: string): number | undefined => {
  const word = readWord(s, i);
  return word !== undefined && word.value.toLowerCase() === kw ? word.pos : undefined;
};

const readOperator = (s: string, i: number): Step<FilterOp> | undefined => {
  const op = FILTER_OPS.find((candidate) => s.startsWith(candidate, i));
  return op === undefined ? undefined : { value: op, pos: i + op.length };
};

const readQuoted = (s: string, i: number): Step<string> => {
  const quote = s.charAt(i);
  let j = i + 1;
  let out = '';
  while (j < s.length) {
    const ch = s.charAt(j);
    if (ch === '\\' && j + 1 < s.length) {
      out += s.charAt(j + 1);
      j += 2;
    } else if (ch === quote) {
      return { value: out, pos: j + 1 };
    } else {
      out += ch;
      j += 1;
    }
  }
  return fail('unterminated quoted value', i);
};

/** A value: quoted, or a bare run up to whitespace or a parenthesis. */
const readValue = (s: string, i: number, op: FilterOp): Step<string> => {
  if (QUOTES.has(s.charAt(i))) return readQuoted(s, i);
  let j = i;
  while (j < s.length && !WHITESPACE.test(s.charAt(j)) && s.charAt(j) !== '(' && s.charAt(j) !== ')') j += 1;
  return j > i ? { value: s.slice(i, j), pos: j } : fail(`expected a value after "${op}"`, i);
};

/** `=~` values must compile and stay within the bounds of {@link filterRegexRejection}. */
const checkRegex = (value: string, position: number): void => {
  const rejection = filterRegexRejection(value);
  if (rejection !== undefined) fail(rejection, position);
};

const term = (field: string, op: FilterOp, value: Step<string>, valuePos: number): Step<FilterNode> => {
  if (op === '=~') checkRegex(value.value, valuePos);
  return { value: { type: 'term', field, op, value: value.value }, pos: value.pos };
};

/** `tag:key op value` — only when a bare key followed by an operator comes after `tag:`. */
const readTagTerm = (s: string, i: number): Step<FilterNode> | undefined => {
  const key = readWord(s, i);
  if (key === undefined) return undefined;
  const op = readOperator(s, skipWs(s, key.pos));
  if (op === undefined) return undefined;
  const valuePos = skipWs(s, op.pos);
  return term(`${TAG_FIELD_PREFIX}${key.value}`, op.value, readValue(s, valuePos, op.value), valuePos);
};

const parseTerm = (s: string, i: number): Step<FilterNode> => {
  if (QUOTES.has(s.charAt(i))) {
    const quoted = readQuoted(s, i);
    return { value: { type: 'text', value: quoted.value }, pos: quoted.pos };
  }
  const word = readWord(s, i) ?? fail(`unexpected operator "${s.charAt(i)}"; a field name must come first`, i);
  const op = readOperator(s, skipWs(s, word.pos));
  if (op === undefined) return { value: { type: 'text', value: word.value }, pos: word.pos };
  const valuePos = skipWs(s, op.pos);
  if (op.value === ':' && word.value.toLowerCase() === 'tag') {
    const tagTerm = readTagTerm(s, valuePos);
    if (tagTerm !== undefined) return tagTerm;
  }
  return term(word.value, op.value, readValue(s, valuePos, op.value), valuePos);
};

const parsePrimary = (s: string, i: number): Step<FilterNode> => {
  const j = skipWs(s, i);
  if (j >= s.length || s.charAt(j) === ')') return fail('expected an expression', j);
  if (keywordAt(s, j, 'and') !== undefined || keywordAt(s, j, 'or') !== undefined) return fail('expected an expression', j);
  if (s.charAt(j) === '(') {
    const inner = parseOr(s, j + 1);
    const k = skipWs(s, inner.pos);
    if (s.charAt(k) !== ')') return fail('expected ")" to close the group', k);
    return { value: inner.value, pos: k + 1 };
  }
  return parseTerm(s, j);
};

const parseNot = (s: string, i: number): Step<FilterNode> => {
  const j = skipWs(s, i);
  const afterNot = keywordAt(s, j, 'not');
  if (afterNot === undefined) return parsePrimary(s, j);
  const operand = parseNot(s, afterNot);
  return { value: { type: 'not', operand: operand.value }, pos: operand.pos };
};

/** Can an operand start at `j`? Anything but the end, a `)` or an AND/OR keyword. */
const startsOperand = (s: string, j: number): boolean =>
  j < s.length && s.charAt(j) !== ')' && keywordAt(s, j, 'and') === undefined && keywordAt(s, j, 'or') === undefined;

const parseAnd = (s: string, i: number): Step<FilterNode> => {
  const first = parseNot(s, i);
  const operands: FilterNode[] = [first.value];
  let pos = first.pos;
  for (;;) {
    const j = skipWs(s, pos);
    const afterAnd = keywordAt(s, j, 'and');
    if (afterAnd === undefined && !startsOperand(s, j)) break;
    const next = parseNot(s, afterAnd ?? j);
    operands.push(next.value);
    pos = next.pos;
  }
  return { value: operands.length === 1 ? first.value : { type: 'and', operands }, pos };
};

const parseOr = (s: string, i: number): Step<FilterNode> => {
  const first = parseAnd(s, i);
  const operands: FilterNode[] = [first.value];
  let pos = first.pos;
  for (;;) {
    const afterOr = keywordAt(s, skipWs(s, pos), 'or');
    if (afterOr === undefined) break;
    const next = parseAnd(s, afterOr);
    operands.push(next.value);
    pos = next.pos;
  }
  return { value: operands.length === 1 ? first.value : { type: 'or', operands }, pos };
};

const parseRoot = (s: string): FilterNode => {
  const start = skipWs(s, 0);
  if (start >= s.length) return { type: 'all' };
  const root = parseOr(s, start);
  const end = skipWs(s, root.pos);
  if (end < s.length) fail(s.charAt(end) === ')' ? 'unexpected ")"' : 'unexpected input', end);
  return root.value;
};

/**
 * Parse a filter expression. Never throws: malformed input yields
 * `{ ok: false, error }` with the 0-based offset of the problem.
 */
export const parseFilter = (input: string): FilterParseResult => {
  try {
    return { ok: true, ast: parseRoot(input) };
  } catch (error) {
    if (error instanceof SyntaxFailure) return { ok: false, error: { message: error.message, position: error.position, input } };
    throw error;
  }
};

/** Thrown by {@link parseFilterOrThrow}; carries the offset and the offending input. */
export class FilterSyntaxCloudmapError extends CloudmapError {
  override readonly name = 'FilterSyntaxCloudmapError';
  readonly position: number;
  readonly input: string;

  constructor(error: FilterSyntaxError) {
    super(E_FILTER_SYNTAX, `${error.message} (at offset ${error.position})`);
    this.position = error.position;
    this.input = error.input;
  }
}

/** Parse a filter expression or throw a {@link CloudmapError} with code `E_FILTER_SYNTAX`. */
export const parseFilterOrThrow = (input: string): FilterNode => {
  const result = parseFilter(input);
  if (result.ok) return result.ast;
  throw new FilterSyntaxCloudmapError(result.error);
};
