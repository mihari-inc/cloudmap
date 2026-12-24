// SPDX-License-Identifier: MIT

/** Row builders for the operation catalogue; data only, no behaviour. */
import type { OperationScope, OperationSpec, PagingSpec, ServiceKey } from './types.js';

/** A pagination plan with one token pair. */
export const page = (inputToken: string, outputToken: string, limitKey?: string, limitValue?: number): PagingSpec =>
  Object.freeze({
    inputToken: Object.freeze([inputToken]),
    outputToken: Object.freeze([outputToken]),
    ...(limitKey === undefined ? {} : { limitKey }),
    ...(limitValue === undefined ? {} : { limitValue }),
  });

/** A pagination plan with several token pairs (Route 53 record sets). */
export const pages = (
  inputToken: readonly string[],
  outputToken: readonly string[],
  limitKey?: string,
  limitValue?: number,
): PagingSpec =>
  Object.freeze({
    inputToken: Object.freeze([...inputToken]),
    outputToken: Object.freeze([...outputToken]),
    ...(limitKey === undefined ? {} : { limitKey }),
    ...(limitValue === undefined ? {} : { limitValue }),
  });

/** Fields of one catalogue row that are not derived from the service. */
export interface RowInput {
  /** SDK command name without the `Command` suffix. */
  readonly command: string;
  /** IAM action; defaults to `<iamService>:<command>`. */
  readonly action?: string;
  /** Pagination plan, or the documented reason the API has none. */
  readonly paging: PagingSpec | string;
  /** Defaults to `regional`. */
  readonly scope?: OperationScope;
  /** Overrides the service's default SDK package (API Gateway v1 vs v2). */
  readonly client?: string;
}

/** Everything a service contributes to every one of its rows. */
export interface ServiceDefaults {
  readonly service: ServiceKey;
  /** SDK package, e.g. `@aws-sdk/client-ec2`. */
  readonly client: string;
  /** IAM service prefix; differs from the service key for ELBv2 and the tagging API. */
  readonly iam: string;
  readonly scope?: OperationScope;
}

const row = (defaults: ServiceDefaults, input: RowInput): OperationSpec =>
  Object.freeze({
    name: `${defaults.service}:${input.command}`,
    service: defaults.service,
    command: `${input.command}Command`,
    client: input.client ?? defaults.client,
    action: input.action ?? `${defaults.iam}:${input.command}`,
    scope: input.scope ?? defaults.scope ?? 'regional',
    ...(typeof input.paging === 'string' ? { unpaginated: input.paging } : { paging: input.paging }),
  });

/** Builds every row of one service. */
export const service = (defaults: ServiceDefaults, rows: readonly RowInput[]): readonly OperationSpec[] =>
  Object.freeze(rows.map((input) => row(defaults, input)));

/** Reason string used for APIs that return their whole result in one response. */
export const SINGLE_RESPONSE = 'the API returns the complete result in one response';

/** Reason string used for APIs whose request already enumerates the items to describe. */
export const BATCH_REQUEST = 'the request enumerates the items to describe, so there is nothing to page through';
