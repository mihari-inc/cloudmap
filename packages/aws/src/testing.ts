// SPDX-License-Identifier: MIT

/**
 * The recorded-fixture harness.
 *
 * Tests replay recorded AWS responses through the same {@link AwsApi} port the
 * SDK adapter implements: no test opens a socket, reads a credential file or
 * needs an account. The harness also records every call, which is what lets
 * `discover.test.ts` assert that a scan issues no operation outside the
 * catalogue — the run-time half of the policy-coverage contract.
 */
import type { AwsApi, AwsCall, AwsResponse } from './api/operations.js';

/** One recorded outcome: a response, a failure to throw, or a function of the call. */
export type RecordedOutcome = AwsResponse | Error | ((call: AwsCall) => AwsResponse | Error);

/**
 * Recorded outcomes per operation name. A list is consumed page by page and its
 * last entry repeats, so a two-page listing is written as two responses.
 * An operation with no entry answers `{}`, which every handler reads as "no rows".
 */
export type RecordedResponses = Readonly<Record<string, RecordedOutcome | readonly RecordedOutcome[]>>;

/** An {@link AwsApi} backed by recorded responses, with the calls it received. */
export interface RecordedApi extends AwsApi {
  /** Every call, in order. */
  readonly calls: readonly AwsCall[];
  /** Distinct operation names that were issued, in first-call order. */
  operations(): readonly string[];
  /** How many times one operation was issued. */
  countOf(operation: string): number;
}

/** Builds an error shaped like an AWS SDK failure. */
export const awsFailure = (name: string, message = `${name} raised by the fixture`): Error =>
  Object.assign(new Error(message), { name, $metadata: { httpStatusCode: name === 'AccessDenied' ? 403 : 400 } });

const outcomeAt = (entry: RecordedOutcome | readonly RecordedOutcome[] | undefined, index: number): RecordedOutcome | undefined => {
  if (entry === undefined) return undefined;
  if (!Array.isArray(entry)) return entry as RecordedOutcome;
  const list = entry as readonly RecordedOutcome[];
  return list[Math.min(index, list.length - 1)];
};

/**
 * Creates the harness.
 *
 * @param responses - recorded outcomes per operation name.
 * @returns an {@link AwsApi} that never touches the network.
 */
export const createRecordedApi = (responses: RecordedResponses): RecordedApi => {
  const calls: AwsCall[] = [];
  const seen = new Map<string, number>();
  const countOf = (operation: string): number => calls.filter((call) => call.operation === operation).length;
  return Object.freeze({
    calls,
    countOf,
    operations: (): readonly string[] => Array.from(new Set(calls.map((call) => call.operation))),
    send: async (call: AwsCall): Promise<AwsResponse> => {
      const index = seen.get(call.operation) ?? 0;
      seen.set(call.operation, index + 1);
      calls.push(call);
      const outcome = outcomeAt(responses[call.operation], index);
      const resolved = typeof outcome === 'function' ? outcome(call) : outcome;
      if (resolved instanceof Error) throw resolved;
      return resolved ?? {};
    },
  });
};
