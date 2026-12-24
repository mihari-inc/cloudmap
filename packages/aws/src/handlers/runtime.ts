// SPDX-License-Identifier: MIT

/**
 * What every service handler shares: the scan context, the batch it returns and
 * the guard that turns a failed call into a coverage row.
 *
 * The guard is the whole partial-results contract in one function. A handler
 * never sees an exception from the port: it gets the rows the call produced, or
 * an empty list plus a {@link Coverage} row naming the service and the reason.
 * A denied RDS therefore costs the RDS nodes and nothing else.
 */
import { resourceId } from '@mihari/cloudmap';
import type { Confidence, Coverage, RelType, Relationship, Resource } from '@mihari/cloudmap';

import type { EdgeAttrs } from '../normalize/edge.js';

import type { AwsApi, AwsResponse, ServiceKey } from '../api/operations.js';
import { GLOBAL_REGION } from '../api/operations.js';
import { classifyFailure, coverageRow } from '../runtime/coverage.js';
import { fetchItems, fetchOne, fetchPages } from '../runtime/paginate.js';
import type { PaginateOptions } from '../runtime/paginate.js';
import { readStrings } from '../read.js';
import type { Json } from '../read.js';
import type { NodeContext } from '../normalize/node.js';

/** Everything a handler needs; immutable for the duration of one (region, service) unit. */
export interface ScanContext {
  readonly api: AwsApi;
  readonly node: NodeContext;
  /** The region being scanned, or {@link GLOBAL_REGION} for a global service. */
  readonly region: string;
  readonly paginate: PaginateOptions;
  /**
   * `false` disables the two env-revealing calls of 05-TECH-DOC.md §7.1
   * (`lambda:GetFunctionConfiguration`, `ecs:DescribeTaskDefinition`).
   */
  readonly envHeuristic: boolean;
  /**
   * ARN → tags, as the `tag:GetResources` index pass already read them.
   *
   * It exists so a handler whose service returns no tags in its describe
   * response does not have to buy a per-resource `List*Tags` call and the IAM
   * action that goes with it: the index pass listed the same ARNs once for the
   * region before any handler ran. Absent (or empty) when the pass was denied,
   * in which case the resource simply carries no tags.
   */
  readonly tagIndex?: ReadonlyMap<string, Readonly<Record<string, string>>> | undefined;
}

/**
 * An edge whose target is known by an alias rather than by an engine id: a load
 * balancer target that is an IP, a CloudFront origin that is a DNS name, a
 * Route 53 alias, an environment variable holding an ARN. The orchestrator
 * resolves it against the whole scan's index once every handler has run, and
 * drops it when nothing matches — a target outside the scan is not a node.
 */
export interface PendingEdge {
  readonly type: RelType;
  /** Engine id of the end the handler knows. */
  readonly from: string;
  /** `nativeId` or `akas[]` entry of the other end. */
  readonly toAka: string;
  readonly confidence?: Confidence | undefined;
  readonly attrs?: EdgeAttrs | undefined;
  /** `true` when the resolved resource is the `from` end and `from` is the `to` end. */
  readonly reverse?: boolean | undefined;
}

/** What one handler produces. */
export interface ServiceBatch {
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
  readonly coverage: readonly Coverage[];
  /** Edges awaiting alias resolution; empty for handlers that need none. */
  readonly pending?: readonly PendingEdge[] | undefined;
}

/** One service's contribution to the scan. */
export interface ServiceHandler {
  readonly service: ServiceKey;
  /** `global` handlers run once per scan; `regional` ones once per region. */
  readonly scope: 'global' | 'regional';
  run(ctx: ScanContext): Promise<ServiceBatch>;
}

/** The result of a guarded call: what it produced, and the coverage rows it owes. */
export interface Attempt<T> {
  readonly value: T;
  readonly coverage: readonly Coverage[];
}

const regionOf = (ctx: ScanContext): string | undefined =>
  ctx.region === GLOBAL_REGION ? undefined : ctx.region;

/**
 * Runs one call, converting any failure into a coverage row.
 *
 * @param ctx - the scan context.
 * @param service - the service the row is attributed to; it names the API, so a
 *   call the ASG handler makes against EC2 is attributed to `ec2`.
 * @param fallback - what the handler gets when the call failed.
 * @param call - the call.
 * @returns the value and the coverage rows (empty when the call succeeded).
 */
export const attempt = async <T>(
  ctx: ScanContext,
  service: ServiceKey,
  fallback: T,
  call: () => Promise<T>,
): Promise<Attempt<T>> => {
  try {
    return { value: await call(), coverage: [] };
  } catch (error) {
    const { status, reason } = classifyFailure(error);
    return {
      value: fallback,
      coverage: [coverageRow({ service, region: regionOf(ctx), status, error: reason })],
    };
  }
};

/** {@link attempt} around a paginated listing; a truncated listing adds its own row. */
export const listItems = async (
  ctx: ScanContext,
  service: ServiceKey,
  operation: string,
  input: Readonly<Record<string, unknown>>,
  itemsPath: string,
): Promise<Attempt<readonly Json[]>> => {
  const outcome = await attempt(ctx, service, { items: [] as readonly Json[], truncated: false }, () =>
    fetchItems(ctx.api, operation, ctx.region, input, itemsPath, ctx.paginate),
  );
  const truncation = outcome.value.truncated
    ? [coverageRow({ service, region: regionOf(ctx), status: 'truncated', error: `${operation}: page ceiling reached` })]
    : [];
  return { value: outcome.value.items, coverage: [...outcome.coverage, ...truncation] };
};

/**
 * {@link listItems} for a listing whose member is an array of strings
 * (`ecs:ListClusters`, `eks:ListClusters`, `dynamodb:ListTables`, `sqs:ListQueues`).
 */
export const listStrings = async (
  ctx: ScanContext,
  service: ServiceKey,
  operation: string,
  input: Readonly<Record<string, unknown>>,
  itemsPath: string,
): Promise<Attempt<readonly string[]>> => {
  const outcome = await attempt(ctx, service, { pages: [] as readonly AwsResponse[], truncated: false }, () =>
    fetchPages(ctx.api, operation, ctx.region, input, ctx.paginate),
  );
  const items = outcome.value.pages.flatMap((page) => readStrings(page, itemsPath));
  const truncation = outcome.value.truncated
    ? [coverageRow({ service, region: regionOf(ctx), status: 'truncated', error: `${operation}: page ceiling reached` })]
    : [];
  return { value: items, coverage: [...outcome.coverage, ...truncation] };
};

/** {@link attempt} around a single-response call. */
export const getOne = async (
  ctx: ScanContext,
  service: ServiceKey,
  operation: string,
  input: Readonly<Record<string, unknown>>,
): Promise<Attempt<Json | undefined>> =>
  attempt(ctx, service, undefined, () => fetchOne(ctx.api, operation, ctx.region, input, ctx.paginate));

const NO_TAGS: Readonly<Record<string, string>> = Object.freeze({});

/**
 * Tags of one ARN as the tagging index pass read them.
 *
 * @param ctx - the scan context.
 * @param arn - the resource ARN, exactly as the service API returned it.
 * @returns the tags, or an empty map when the ARN was untagged or the index pass
 *   was denied — never `undefined`, so a caller never has to branch.
 */
export const indexedTags = (ctx: ScanContext, arn: string): Readonly<Record<string, string>> =>
  ctx.tagIndex?.get(arn) ?? NO_TAGS;

/** The `ok` row a handler adds once it knows how many nodes it produced. */
export const okRow = (ctx: ScanContext, service: ServiceKey, rows: number): Coverage =>
  coverageRow({ service, region: regionOf(ctx), status: 'ok', rows });

/** Engine id of an AWS resource; the AWS `typeKey` is the type itself. */
export const nodeId = (ctx: ScanContext, type: string, nativeId: string): Promise<string> =>
  resourceId('aws', type, ctx.node.account, nativeId);
