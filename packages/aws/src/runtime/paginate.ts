// SPDX-License-Identifier: MIT

/**
 * The one place a request reaches the port.
 *
 * Every listing is paginated with the plan the catalogue declares and an
 * explicit page size (05-TECH-DOC.md §11.1: an unpaginated EC2 call falls into
 * the smaller throttling bucket), every attempt goes through the jittered
 * backoff of `backoff.ts`, and the page loop is bounded so a paginator that
 * keeps handing back a token cannot spin: it stops and says `truncated`.
 *
 * An operation absent from the catalogue is refused before any call is made,
 * which is what makes the policy-coverage assertion binding at run time and not
 * only in the table.
 */
import { CloudmapError } from '@mihari/cloudmap';

import { operation } from '../api/operations.js';
import type { AwsApi, AwsResponse, OperationSpec } from '../api/operations.js';
import { at, isObject, readObjects } from '../read.js';
import type { Json } from '../read.js';
import { withRetry } from './backoff.js';
import type { RetryOptions } from './backoff.js';

/** Raised when code asks for an operation the catalogue does not enumerate. */
export const E_AWS_UNKNOWN_OPERATION = 'E_AWS_UNKNOWN_OPERATION';

/** Default ceiling on the number of pages of one listing. */
export const DEFAULT_MAX_PAGES = 1_000;

/** Knobs of {@link fetchPages}. */
export interface PaginateOptions extends RetryOptions {
  /** Page ceiling; defaults to {@link DEFAULT_MAX_PAGES}. */
  readonly maxPages?: number;
}

/** Result of a listing: its pages and whether the ceiling cut it short. */
export interface PageResult {
  readonly pages: readonly AwsResponse[];
  readonly truncated: boolean;
}

/** Result of {@link fetchItems}: the concatenated members and the truncation flag. */
export interface ItemResult {
  readonly items: readonly Json[];
  readonly truncated: boolean;
}

const specOf = (name: string): OperationSpec => {
  const spec = operation(name);
  if (spec === undefined) {
    throw new CloudmapError(
      E_AWS_UNKNOWN_OPERATION,
      `${name} is not in the AWS operation catalogue; add it to src/api/operations*.ts together with its IAM action`,
    );
  }
  return spec;
};

const firstInput = (spec: OperationSpec, input: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const limitKey = spec.paging?.limitKey;
  const limitValue = spec.paging?.limitValue;
  if (limitKey === undefined || limitValue === undefined || limitKey in input) return input;
  return Object.freeze({ ...input, [limitKey]: limitValue });
};

/** The tokens of a response, positionally matched to the plan's input members. */
const tokensOf = (spec: OperationSpec, response: AwsResponse): readonly (string | undefined)[] =>
  (spec.paging?.outputToken ?? []).map((path) => {
    const value = at(response, path);
    return typeof value === 'string' && value !== '' ? value : undefined;
  });

const nextInput = (
  spec: OperationSpec,
  input: Readonly<Record<string, unknown>>,
  tokens: readonly (string | undefined)[],
): Readonly<Record<string, unknown>> => {
  const members = spec.paging?.inputToken ?? [];
  const assigned = members.reduce<Record<string, unknown>>((acc, member, index) => {
    const token = tokens[index];
    return token === undefined ? acc : { ...acc, [member]: token };
  }, {});
  const cleared = members.filter((_member, index) => tokens[index] === undefined);
  const kept = Object.fromEntries(Object.entries(input).filter(([key]) => !cleared.includes(key)));
  return Object.freeze({ ...kept, ...assigned });
};

/**
 * Runs a listing to completion.
 *
 * @param api - the port.
 * @param name - a catalogue operation name, e.g. `ec2:DescribeInstances`.
 * @param region - the region, or `global` for a global service.
 * @param input - the request members that are not pagination.
 * @param options - retry and page-ceiling knobs.
 * @returns every page in order and whether the ceiling stopped the loop.
 * @throws {@link CloudmapError} `E_AWS_UNKNOWN_OPERATION` for an unenumerated
 *   operation, or the port's error when the retries are exhausted.
 */
export const fetchPages = async (
  api: AwsApi,
  name: string,
  region: string,
  input: Readonly<Record<string, unknown>>,
  options: PaginateOptions = {},
): Promise<PageResult> => {
  const spec = specOf(name);
  const maxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES);
  const step = async (
    request: Readonly<Record<string, unknown>>,
    collected: readonly AwsResponse[],
  ): Promise<PageResult> => {
    const response = await withRetry(() => api.send({ operation: name, region, input: request }), options);
    const pages = [...collected, response];
    if (spec.paging === undefined) return { pages, truncated: false };
    const tokens = tokensOf(spec, response);
    if (tokens.every((token) => token === undefined)) return { pages, truncated: false };
    if (pages.length >= maxPages) return { pages, truncated: true };
    return step(nextInput(spec, request, tokens), pages);
  };
  return step(firstInput(spec, input), []);
};

/**
 * {@link fetchPages} followed by the concatenation of one array member.
 *
 * @param itemsPath - dotted path of the member holding the page's items.
 */
export const fetchItems = async (
  api: AwsApi,
  name: string,
  region: string,
  input: Readonly<Record<string, unknown>>,
  itemsPath: string,
  options: PaginateOptions = {},
): Promise<ItemResult> => {
  const result = await fetchPages(api, name, region, input, options);
  return { items: result.pages.flatMap((page) => readObjects(page, itemsPath)), truncated: result.truncated };
};

/**
 * {@link fetchPages} for an operation that returns one object rather than a list.
 *
 * @returns the first page, or `undefined` when the response was not an object.
 */
export const fetchOne = async (
  api: AwsApi,
  name: string,
  region: string,
  input: Readonly<Record<string, unknown>>,
  options: PaginateOptions = {},
): Promise<AwsResponse | undefined> => {
  const result = await fetchPages(api, name, region, input, options);
  const page = result.pages[0];
  return isObject(page) ? page : undefined;
};
