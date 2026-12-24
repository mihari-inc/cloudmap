// SPDX-License-Identifier: MIT

/**
 * Search and dim: the query is the package filter grammar (`./filter`), and a
 * non-match is dimmed to exactly {@link DIM_OPACITY} in place. Nothing here moves
 * a node — dimming is a pure paint change, so a search never re-lays out.
 *
 * The grammar evaluates against a {@link Resource}, which only the host owns; when
 * `resolveResource` returns nothing for a drawn node the query degrades to a
 * case-insensitive substring match over the node's own text (id, kind, label).
 */
import { compileFilter } from '../filter/eval.js';
import type { FilterContext } from '../filter/eval.js';
import { parseFilterOrThrow } from '../filter/parse.js';
import type { Resource } from '../model/resource.js';

/** Opacity of a node the query does not match. */
export const DIM_OPACITY = 0.32;
/** Attribute marking a dimmed element, for host CSS and end-to-end tests. */
export const DIM_ATTRIBUTE = 'data-dimmed';
/** Transition used when the host has not asked for reduced motion. */
export const DIM_TRANSITION = 'opacity 150ms ease-out';

/** What the viewer knows about one drawn node when the query runs. */
export interface SearchInput {
  readonly resourceId: string;
  /** Lower-cased id, kind and label of the node. */
  readonly text: string;
}

/** A compiled query. */
export type SearchPredicate = (input: SearchInput) => boolean;

/** Options of {@link compileSearch}. */
export interface SearchOptions {
  /** The resource a drawn node stands for; without it the query is a substring match. */
  readonly resolveResource?: ((resourceId: string) => Resource | undefined) | undefined;
  /** Host field hooks passed to the filter evaluator. */
  readonly context?: FilterContext | undefined;
}

/**
 * Compiles a filter query into a per-node predicate.
 *
 * The predicate runs on every drawn node on every keystroke, so an `=~` value is
 * bounded by the filter grammar itself (length cap plus a nested-quantifier
 * check, `../filter/regex-safety.js`): a pattern that could backtrack
 * catastrophically is a parse error, never a hung frame.
 *
 * @param query - Filter grammar; an empty query matches every node.
 * @param options - Resource resolution and filter context.
 * @returns The predicate.
 * @throws A `CloudmapError` with code `E_FILTER_SYNTAX` when the query does not parse.
 */
export const compileSearch = (query: string, options: SearchOptions = {}): SearchPredicate => {
  const trimmed = query.trim();
  if (trimmed === '') return () => true;
  const predicate = compileFilter(parseFilterOrThrow(trimmed), options.context);
  const needle = trimmed.toLowerCase();
  return (input) => {
    const resource = options.resolveResource?.(input.resourceId);
    return resource === undefined ? input.text.includes(needle) : predicate(resource);
  };
};

/** Options of {@link dim}. */
export interface DimOptions {
  /** Opacity of the dimmed element (default {@link DIM_OPACITY}). */
  readonly opacity?: number | undefined;
  /** CSS transition to set, or `null` for an immediate change (reduced motion). */
  readonly transition?: string | null | undefined;
}

/** Dims one element in place and marks it with {@link DIM_ATTRIBUTE}. */
export const dim = (element: SVGElement, options: DimOptions = {}): void => {
  if (typeof options.transition === 'string') element.style.transition = options.transition;
  element.style.opacity = String(options.opacity ?? DIM_OPACITY);
  element.setAttribute(DIM_ATTRIBUTE, 'true');
};

/** Restores an element {@link dim} touched, leaving no attribute behind. */
export const undim = (element: SVGElement): void => {
  element.style.removeProperty('opacity');
  element.style.removeProperty('transition');
  element.removeAttribute(DIM_ATTRIBUTE);
  if (element.style.length === 0) element.removeAttribute('style');
};
