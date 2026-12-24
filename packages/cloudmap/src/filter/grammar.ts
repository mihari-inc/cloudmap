// SPDX-License-Identifier: MIT

/**
 * Filter expression grammar: AST node types, the operator and keyword tables and
 * the printer. `parse.ts` turns text into this AST, `eval.ts` matches resources
 * against it. The grammar is documented in `docs/filter-grammar.md`.
 */

/** Comparison operators, longest first — the scanner tries them in this order. */
export const FILTER_OPS = Object.freeze(['>=', '<=', '!=', '=~', '=', ':', '>', '<'] as const);
export type FilterOp = (typeof FILTER_OPS)[number];

/** Reserved words (matched case-insensitively). They cannot be used as bare field names. */
export const FILTER_KEYWORDS: readonly string[] = Object.freeze(['and', 'or', 'not']);

/** Prefix of a tag term's field: `tag:env=prod` → field `tag:env`. */
export const TAG_FIELD_PREFIX = 'tag:';

/** Error code of {@link FilterSyntaxCloudmapError}. */
export const E_FILTER_SYNTAX = 'E_FILTER_SYNTAX';

/** The empty expression — matches every resource. Valid only as the root node. */
export interface AllNode {
  readonly type: 'all';
}

/** `field op value`; `field` may carry the `tag:` prefix. */
export interface TermNode {
  readonly type: 'term';
  readonly field: string;
  readonly op: FilterOp;
  readonly value: string;
}

/** A bare word or quoted string: case-insensitive substring search across the resource. */
export interface TextNode {
  readonly type: 'text';
  readonly value: string;
}

export interface NotNode {
  readonly type: 'not';
  readonly operand: FilterNode;
}

/** Conjunction; always at least two operands, never directly nested in another `and`. */
export interface AndNode {
  readonly type: 'and';
  readonly operands: readonly FilterNode[];
}

/** Disjunction; always at least two operands, never directly nested in another `or`. */
export interface OrNode {
  readonly type: 'or';
  readonly operands: readonly FilterNode[];
}

export type FilterNode = AllNode | TermNode | TextNode | NotNode | AndNode | OrNode;

/** A syntax error with its 0-based character offset in the input. */
export interface FilterSyntaxError {
  readonly message: string;
  readonly position: number;
  readonly input: string;
}

export type FilterParseResult =
  | { readonly ok: true; readonly ast: FilterNode }
  | { readonly ok: false; readonly error: FilterSyntaxError };

/** `true` when `word` is one of the reserved keywords (case-insensitive). */
export const isFilterKeyword = (word: string): boolean => FILTER_KEYWORDS.includes(word.toLowerCase());

/** Characters that end a bare word: whitespace, parentheses, quotes and operator characters. */
const BARE_VALUE = /^[^\s()"'=!<>:~\\]+$/;

/** Quote a value with `"…"`, escaping backslashes and double quotes. */
export const quoteFilterValue = (value: string): string => `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/** Print a value bare when the scanner would read it back unchanged, quoted otherwise. */
export const printFilterValue = (value: string): string =>
  BARE_VALUE.test(value) && !isFilterKeyword(value) ? value : quoteFilterValue(value);

const wrap = (text: string): string => `(${text})`;

const printOperand = (node: FilterNode, parent: 'and' | 'or' | 'not'): string => {
  const printed = printFilter(node);
  if (parent === 'or') return node.type === 'or' ? wrap(printed) : printed;
  return node.type === 'and' || node.type === 'or' ? wrap(printed) : printed;
};

/**
 * Render an AST back to source text. `parseFilter(printFilter(ast))` yields an
 * equal AST for every canonical tree (no `and` directly inside `and`, no `or`
 * directly inside `or`, `all` only at the root).
 */
export const printFilter = (node: FilterNode): string => {
  switch (node.type) {
    case 'all':
      return '';
    case 'term':
      return `${node.field}${node.op}${printFilterValue(node.value)}`;
    case 'text':
      return printFilterValue(node.value);
    case 'not':
      return `NOT ${printOperand(node.operand, 'not')}`;
    case 'and':
      return node.operands.map((operand) => printOperand(operand, 'and')).join(' AND ');
    case 'or':
      return node.operands.map((operand) => printOperand(operand, 'or')).join(' OR ');
  }
};
