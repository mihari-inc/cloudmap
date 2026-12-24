// SPDX-License-Identifier: MIT

/**
 * The Azure Resource Graph paging client.
 *
 * Two limits shape every read, and both are the service's, not ours:
 *
 * - **`top: 1000`, then `$skipToken`.** ARG never returns more than a thousand
 *   rows in a page and hands back an opaque cursor for the next one. Paging
 *   stops when, and only when, no cursor comes back.
 * - **300 subscriptions per query.** A query carries an explicit subscription
 *   list; a tenant larger than the cap is split into whole batches and each is
 *   paged in turn. The list is always explicit — never omitted to mean "the
 *   whole tenant" — so the blast radius of a query is always stated.
 *
 * On top of those sits the throttling discipline of `quota.ts`, and it is the
 * reason this client is not thirty lines long. ARG budgets queries and reports
 * the budget in headers; when the budget is spent it may answer **`200` with a
 * short page and no cursor**. Paging on the cursor alone therefore ends early
 * and silently, and the estate that gets pushed is missing whatever came next.
 *
 * So the loop compares the rows it has against the `totalRecords` ARG itself
 * reported, and a short result with a spent budget is a *retry*, not an end.
 * If the rows still do not add up once the retries are gone, it throws
 * {@link E_ARG_TRUNCATED}: a discovery that failed loudly is recoverable, a
 * topology quietly missing half a tenant is not.
 */
import { CloudmapError } from '@mihari/cloudmap';

import { backoffDelayMs, isThrottled, parseQuota } from './quota.js';
import type { ArgPage, ArgRequest, ArgResponse, ArgRow, ArgTransport, Sleep } from './types.js';

/** ARG never returns more rows than this in one page. */
export const PAGE_TOP = 1000;

/** Subscriptions one query may name. A larger tenant is split into whole batches. */
export const SUBSCRIPTION_BATCH = 300;

/** How many times one page is re-asked for while the quota is spent. */
export const MAX_THROTTLE_RETRIES = 6;

/** Wait used when a `429` carries neither `Retry-After` nor a quota window. */
export const DEFAULT_RETRY_MS = 2_000;

/** ARG refused the query, or the request was not one we are willing to send. */
export const E_ARG_QUERY = 'E_ARG_QUERY';
/** Paging ended with fewer rows than ARG said the query matched. */
export const E_ARG_TRUNCATED = 'E_ARG_TRUNCATED';

/** Options of {@link queryAll}. */
export interface QueryOptions {
  /** Pause between pages; injected by tests so a run never actually waits. */
  readonly sleep?: Sleep;
  /** Page size; the ARG maximum by default. */
  readonly top?: number;
}

const wait: Sleep = async (ms) => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** Splits a subscription list into batches no larger than the cap. */
export const batchSubscriptions = (subscriptions: readonly string[]): readonly (readonly string[])[] => {
  const batches: string[][] = [];
  for (let index = 0; index < subscriptions.length; index += SUBSCRIPTION_BATCH) {
    batches.push([...subscriptions.slice(index, index + SUBSCRIPTION_BATCH)]);
  }
  return batches;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Reads an ARG page out of a response body, tolerating a body that is not one. */
const pageOf = (body: unknown): ArgPage => {
  if (!isRecord(body)) return { data: [] };
  const data = Array.isArray(body['data']) ? (body['data'] as readonly ArgRow[]) : [];
  const token = typeof body['$skipToken'] === 'string' && body['$skipToken'] !== '' ? body['$skipToken'] : undefined;
  const total = typeof body['totalRecords'] === 'number' ? body['totalRecords'] : undefined;
  const truncated = typeof body['resultTruncated'] === 'string' ? body['resultTruncated'] : undefined;
  return {
    data,
    ...(token === undefined ? {} : { $skipToken: token }),
    ...(total === undefined ? {} : { totalRecords: total }),
    ...(truncated === undefined ? {} : { resultTruncated: truncated }),
  };
};

/** The error message ARG put in the body, when it put one there. */
const errorMessage = (body: unknown): string => {
  if (!isRecord(body)) return 'no error body';
  const error = body['error'];
  if (!isRecord(error)) return 'no error body';
  const code = typeof error['code'] === 'string' ? error['code'] : 'Unknown';
  const message = typeof error['message'] === 'string' ? error['message'] : '';
  return message === '' ? code : `${code}: ${message}`;
};

/** `Retry-After` in milliseconds, for the seconds form ARM uses. */
const retryAfterMs = (headers: Headers): number => {
  const raw = headers.get('retry-after');
  const seconds = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : 0;
};

/** How long to wait after a throttled response, from whichever signal it carried. */
const throttleDelay = (response: ArgResponse): number => {
  const quota = parseQuota(response.headers);
  const fromQuota = backoffDelayMs(quota);
  const fromHeader = retryAfterMs(response.headers);
  return Math.max(fromQuota, fromHeader) || DEFAULT_RETRY_MS;
};

/**
 * Pages one KQL query over one batch of subscriptions.
 *
 * @throws CloudmapError `E_ARG_QUERY` when ARG refuses the query.
 * @throws CloudmapError `E_ARG_TRUNCATED` when the retries run out with rows missing.
 */
const pageBatch = async (
  transport: ArgTransport,
  query: string,
  subscriptions: readonly string[],
  top: number,
  sleep: Sleep,
): Promise<readonly ArgRow[]> => {
  const rows: ArgRow[] = [];
  let skipToken: string | undefined;
  let retries = 0;

  for (;;) {
    const request: ArgRequest = { query, subscriptions, top, ...(skipToken === undefined ? {} : { skipToken }) };
    const response = await transport(request);
    const quota = parseQuota(response.headers);
    const throttled = isThrottled(response.status, quota);

    if (response.status === 429) {
      // A plain 429: the page produced nothing, so re-ask for the same cursor.
      if (retries >= MAX_THROTTLE_RETRIES) {
        throw new CloudmapError(E_ARG_QUERY, `${E_ARG_QUERY}: Azure Resource Graph kept answering 429 after ${MAX_THROTTLE_RETRIES} retries`);
      }
      retries += 1;
      await sleep(throttleDelay(response));
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      throw new CloudmapError(E_ARG_QUERY, `${E_ARG_QUERY}: Azure Resource Graph answered ${response.status} (${errorMessage(response.body)})`);
    }

    const page = pageOf(response.body);
    const expected = page.totalRecords;
    const short = expected !== undefined && rows.length + page.data.length < expected;

    // THE TRAP. A spent budget cuts a 200 short and drops the cursor. Accepting
    // it would return a partial estate that looks complete, so re-ask instead.
    if (page.$skipToken === undefined && short && (throttled || page.resultTruncated === 'true')) {
      if (retries >= MAX_THROTTLE_RETRIES) {
        throw new CloudmapError(
          E_ARG_TRUNCATED,
          `${E_ARG_TRUNCATED}: Azure Resource Graph returned ${rows.length + page.data.length} of ${expected} rows and stopped paging; the quota was spent and did not recover in ${MAX_THROTTLE_RETRIES} retries`,
        );
      }
      retries += 1;
      await sleep(throttleDelay(response));
      continue;
    }

    rows.push(...page.data);
    retries = 0;

    if (page.$skipToken === undefined) {
      if (expected !== undefined && rows.length < expected) {
        throw new CloudmapError(E_ARG_TRUNCATED, `${E_ARG_TRUNCATED}: Azure Resource Graph returned ${rows.length} of ${expected} rows and stopped paging`);
      }
      return rows;
    }

    skipToken = page.$skipToken;
    // Pace the next page off the budget even when this one was not throttled.
    const delay = backoffDelayMs(quota);
    if (delay > 0) await sleep(delay);
  }
};

/**
 * Runs a KQL query across every subscription and returns every row.
 *
 * @param transport - the port the request goes through; recorded in tests.
 * @param query - KQL text, from `kql.ts`.
 * @param subscriptions - subscriptions to scope to; must not be empty.
 * @param options - page size and the injected pause.
 * @returns every row, in batch then page order.
 * @throws CloudmapError `E_ARG_QUERY` with no subscription, or when ARG refuses.
 * @throws CloudmapError `E_ARG_TRUNCATED` when a batch ends short of `totalRecords`.
 */
export const queryAll = async (
  transport: ArgTransport,
  query: string,
  subscriptions: readonly string[],
  options: QueryOptions = {},
): Promise<readonly ArgRow[]> => {
  if (subscriptions.length === 0) {
    throw new CloudmapError(E_ARG_QUERY, `${E_ARG_QUERY}: a query must name at least one subscription; cloudmap never asks ARG for an unscoped tenant read`);
  }
  const sleep = options.sleep ?? wait;
  const top = options.top ?? PAGE_TOP;
  const rows: ArgRow[] = [];
  for (const batch of batchSubscriptions(subscriptions)) {
    rows.push(...(await pageBatch(transport, query, batch, top, sleep)));
  }
  return rows;
};
