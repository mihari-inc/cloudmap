// SPDX-License-Identifier: MIT

/**
 * Per-service outcomes.
 *
 * The contract of 03-ARCHITECTURE.md §3 is that a failure is data, never an
 * exception: `AccessDenied`, throttling exhaustion, a timeout and a truncation
 * are {@link Coverage} rows, the run is `partial`, and every other service still
 * returns its resources. Nothing in this file throws.
 *
 * Everything is pure: {@link mergeCoverage} builds a new list and never touches
 * the rows it is given.
 */
import type { Coverage } from '@mihari/cloudmap';

/** The subset of {@link Coverage.status} that means "something was lost". */
export type FailureStatus = Exclude<Coverage['status'], 'ok'>;

/** A classified failure: the coverage status it becomes and the reason to show. */
export interface ClassifiedFailure {
  readonly status: FailureStatus;
  /** `<ErrorName>: <message>` — never any other property of the error object. */
  readonly reason: string;
}

const DENIED_NAMES: ReadonlySet<string> = new Set([
  'AccessDenied',
  'AccessDeniedException',
  'AuthFailure',
  'Client.UnauthorizedOperation',
  'Forbidden',
  'InvalidClientTokenId',
  'MissingAuthenticationToken',
  'NotAuthorized',
  'UnauthorizedOperation',
  'UnrecognizedClientException',
]);

const THROTTLED_NAMES: ReadonlySet<string> = new Set([
  'BandwidthLimitExceeded',
  'EC2ThrottledException',
  'LimitExceededException',
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
  'RequestThrottled',
  'RequestThrottledException',
  'SlowDown',
  'ThrottledException',
  'Throttling',
  'ThrottlingException',
  'TooManyRequestsException',
]);

const TIMEOUT_NAMES: ReadonlySet<string> = new Set([
  'AbortError',
  'ETIMEDOUT',
  'RequestTimeout',
  'RequestTimeoutException',
  'TimeoutError',
]);

const UNSUPPORTED_NAMES: ReadonlySet<string> = new Set([
  'InvalidAction',
  'OptInRequired',
  'SubscriptionRequiredException',
  'UnsupportedOperation',
]);

const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;

const readStringProperty = (value: unknown, key: string): string | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const property = (value as Record<string, unknown>)[key];
  return typeof property === 'string' && property !== '' ? property : undefined;
};

/** The AWS error name of a thrown value (`name`, or the `code` older clients set). */
export const awsErrorName = (error: unknown): string | undefined =>
  readStringProperty(error, 'name') ?? readStringProperty(error, 'code');

const httpStatus = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  const metadata = (error as { $metadata?: unknown }).$metadata;
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  const code = (metadata as { httpStatusCode?: unknown }).httpStatusCode;
  return typeof code === 'number' ? code : undefined;
};

/** `name` and the `code` older clients set are both candidates: a Node system error carries `name: 'Error'`. */
const candidateNames = (error: unknown): readonly string[] =>
  [readStringProperty(error, 'name'), readStringProperty(error, 'code')].filter((value): value is string => value !== undefined);

const statusOf = (names: readonly string[], http: number | undefined): FailureStatus => {
  if (names.some((name) => DENIED_NAMES.has(name))) return 'denied';
  if (names.some((name) => THROTTLED_NAMES.has(name))) return 'throttled';
  if (names.some((name) => TIMEOUT_NAMES.has(name))) return 'timeout';
  if (names.some((name) => UNSUPPORTED_NAMES.has(name))) return 'unsupported';
  if (http === HTTP_FORBIDDEN) return 'denied';
  if (http === HTTP_TOO_MANY_REQUESTS) return 'throttled';
  // The v1 status enum has no generic failure value; `unsupported` is the honest
  // bucket for "this service could not be read", and the name is kept in `error`.
  return 'unsupported';
};

const MAX_REASON_LENGTH = 200;

const reasonOf = (error: unknown, name: string | undefined): string => {
  const message = readStringProperty(error, 'message') ?? '';
  const text = name === undefined ? message : message === '' ? name : `${name}: ${message}`;
  return text.slice(0, MAX_REASON_LENGTH);
};

/**
 * Classifies a thrown value onto a coverage status.
 *
 * @param error - whatever the port threw.
 * @returns the status and a reason built from the error's name and message only —
 *   never from any other property, so a credential or a payload glued onto the
 *   error object cannot leak into a snapshot.
 */
export const classifyFailure = (error: unknown): ClassifiedFailure => {
  const name = awsErrorName(error);
  return { status: statusOf(candidateNames(error), httpStatus(error)), reason: reasonOf(error, name) };
};

/** `true` when a failure is worth retrying: throttling and timeouts, nothing else. */
export const isRetryable = (status: FailureStatus): boolean => status === 'throttled' || status === 'timeout';

/** Fields of one coverage row; `provider` is always `aws`. */
export interface CoverageInput {
  readonly service: string;
  readonly region?: string | undefined;
  readonly status: Coverage['status'];
  readonly rows?: number | undefined;
  readonly error?: string | undefined;
}

/** Builds one immutable coverage row. */
export const coverageRow = (input: CoverageInput): Coverage =>
  Object.freeze({
    provider: 'aws' as const,
    ...(input.region === undefined ? {} : { region: input.region }),
    service: input.service,
    status: input.status,
    ...(input.rows === undefined ? {} : { rows: input.rows }),
    ...(input.error === undefined ? {} : { error: input.error }),
  });

/** Worst-first order: the status a merged row takes when several disagree. */
const SEVERITY: readonly Coverage['status'][] = Object.freeze([
  'ok',
  'truncated',
  'unsupported',
  'timeout',
  'throttled',
  'denied',
]);

const severityOf = (status: Coverage['status']): number => SEVERITY.indexOf(status);

const worse = (a: Coverage, b: Coverage): Coverage => (severityOf(b.status) > severityOf(a.status) ? b : a);

const combine = (a: Coverage, b: Coverage): Coverage => {
  const rows = (a.rows ?? 0) + (b.rows ?? 0);
  const kept = worse(a, b);
  const error = kept.error ?? a.error ?? b.error;
  return Object.freeze({
    provider: 'aws' as const,
    ...(a.region === undefined ? {} : { region: a.region }),
    service: a.service,
    status: kept.status,
    ...(a.rows === undefined && b.rows === undefined ? {} : { rows }),
    ...(error === undefined ? {} : { error }),
  });
};

/**
 * Folds several rows for the same `(region, service)` into one: the worst status
 * wins, the row counts add up and the first reason is kept.
 *
 * @param rows - rows in production order.
 * @returns a new list, one row per `(region, service)`, first-seen order.
 */
export const mergeCoverage = (rows: readonly Coverage[]): readonly Coverage[] => {
  const merged = rows.reduce<ReadonlyMap<string, Coverage>>((acc, row) => {
    const key = `${row.region ?? ''}|${row.service}`;
    const previous = acc.get(key);
    return new Map(acc).set(key, previous === undefined ? row : combine(previous, row));
  }, new Map());
  return Object.freeze([...merged.values()]);
};

/** Outcome of a whole run: `partial` as soon as one row is not `ok`, never `failed`. */
export const runStatus = (rows: readonly Coverage[]): 'complete' | 'partial' =>
  rows.every((row) => row.status === 'ok') ? 'complete' : 'partial';
