// SPDX-License-Identifier: MIT

/**
 * Filter grammar: `parseFilter` (text → AST with error offsets), `printFilter`
 * (AST → text), `compileFilter` / `evalFilter` / `matchFilter` (AST → resource
 * predicate). Documented in `docs/filter-grammar.md`.
 */
export {
  E_FILTER_SYNTAX,
  FILTER_KEYWORDS,
  FILTER_OPS,
  TAG_FIELD_PREFIX,
  isFilterKeyword,
  printFilter,
  printFilterValue,
  quoteFilterValue,
} from './grammar.js';
export type {
  AllNode,
  AndNode,
  FilterNode,
  FilterOp,
  FilterParseResult,
  FilterSyntaxError,
  NotNode,
  OrNode,
  TermNode,
  TextNode,
} from './grammar.js';
export { FilterSyntaxCloudmapError, parseFilter, parseFilterOrThrow } from './parse.js';
export { FILTER_FIELDS, canonicalFilterField, compileFilter, evalFilter, matchFilter, resolveFilterField } from './eval.js';
export type { FilterContext, FilterFieldDef, FilterPredicate } from './eval.js';
