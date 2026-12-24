// SPDX-License-Identifier: MIT

/**
 * The Azure Retail Prices loader.
 *
 * THE API. `prices.azure.com/api/retail/prices` is unauthenticated — no subscription,
 * no token, nothing to leak — and rate-limited to roughly **2 requests per second**,
 * answering HTTP 429 when that is exceeded. Backoff is therefore not defensive
 * padding but part of the protocol: {@link loadAzureRetailPrices} honours `Retry-After`,
 * falls back to exponential delay, and paces successive pages so it stays under the
 * limit instead of discovering it. It is also natively EUR — `currencyCode='EUR'` is
 * answered in euros — which is why nothing here converts anything. No exchange rate
 * means no second staleness to reason about.
 *
 * A REGION SYNCS WHOLE. There is no per-service conditional request to make: the
 * filter is `armRegionName eq '<region>'` and the answer is paginated, roughly 15,757
 * items for `westeurope` over about 16 pages of 1,000. Either the whole region is
 * re-read or none of it is.
 *
 * THE BUG THIS FILE EXISTS TO PREVENT. Azure publishes the SAME VM size several times
 * over: once on demand, once as `Spot`, once as `Low Priority`, plus reservation rows.
 * They differ only in `skuName` / `meterName`, and every one of them carries a real
 * price for `Standard_D2s_v3`. Insert them all and a single VM size is counted three
 * times, with the cheapest, least-applicable rate among them — Spot capacity can be
 * reclaimed at any moment and is not what an inventoried VM costs. They are therefore
 * dropped BEFORE anything is inserted, never filtered downstream, and
 * `azure-retail.test.ts` counts one VM size before and after to keep it that way.
 *
 * VERIFIED, OR NOTHING. Every page is schema-checked and the currency is verified on
 * the envelope and on each item. A page that fails rejects the whole import, including
 * the pages already read: a half-imported price list is worse than none, because it
 * looks complete.
 */
import { z } from 'zod';

import { CloudmapError } from '../../errors.js';
import { PURCHASE_OPTION } from '../price-source.js';
import type { PriceCatalogue, PriceEntry } from '../price-source.js';

import type { PriceHttpClient, PriceHttpResponse, Sleep } from './http.js';

/** A page was unreadable, failed its shape check, or never stopped throttling. */
export const E_PRICE_SYNC_AZURE = 'E_PRICE_SYNC_AZURE';

/** The public, credential-free retail prices endpoint. */
export const AZURE_RETAIL_ENDPOINT = 'https://prices.azure.com/api/retail/prices';

/** The version that exposes `armRegionName`, `armSkuName` and savings-plan rows. */
export const AZURE_API_VERSION = '2023-01-01-preview';

/** ~2 requests/second is the documented ceiling, so 500 ms apart is the pace. */
export const AZURE_MIN_INTERVAL_MS = 500;

/** Statuses worth retrying: throttling, and a gateway that is briefly unavailable. */
const RETRYABLE = Object.freeze(new Set([429, 503]));

/** Inputs of one region sync. */
export interface AzureRetailOptions {
  /** Host-supplied transport; this module never opens a connection itself. */
  readonly client: PriceHttpClient;
  /** An ARM region name, e.g. `westeurope`. */
  readonly region: string;
  /** Catalogue-level timestamp. Rows carry their meter's effective date. */
  readonly asOf: string;
  /** Overridable for a mirror. Defaults to {@link AZURE_RETAIL_ENDPOINT}. */
  readonly endpoint?: string;
  /** Injected so a backoff can be proved without spending the wall clock. */
  readonly sleep?: Sleep;
  /** Pace between pages. Defaults to {@link AZURE_MIN_INTERVAL_MS}. */
  readonly minIntervalMs?: number;
  /** Tries per page before giving up. Defaults to 6. */
  readonly maxAttempts?: number;
  /** Delay for the first retry when the vendor sends no `Retry-After`. */
  readonly baseDelayMs?: number;
  /** Ceiling on one backoff wait. */
  readonly maxDelayMs?: number;
  /** Stops a malformed `NextPageLink` chain from running forever. */
  readonly maxPages?: number;
}

/** What one region sync produced. */
export interface AzureRetailResult {
  /** Rows for the whole region, in vendor order. EUR, never converted. */
  readonly catalogue: PriceCatalogue;
  /** Pages actually read. */
  readonly pages: number;
  /** Items the vendor returned, before filtering. */
  readonly items: number;
  /** Items dropped: Spot, Low Priority, reservations and savings plans. */
  readonly excluded: number;
}

const ItemSchema = z.object({
  currencyCode: z.string().min(1),
  retailPrice: z.number().nonnegative(),
  unitOfMeasure: z.string().min(1),
  armRegionName: z.string().min(1),
  meterName: z.string().min(1),
  skuName: z.string().min(1),
  productName: z.string().min(1),
  serviceName: z.string().min(1),
  serviceFamily: z.string().min(1),
  type: z.string().min(1),
  armSkuName: z.string().optional(),
  reservationTerm: z.string().nullish(),
  effectiveStartDate: z.string().optional(),
});

const PageSchema = z.object({
  BillingCurrency: z.string().min(1),
  Items: z.array(ItemSchema),
  NextPageLink: z.string().nullish(),
  Count: z.number().int().nonnegative().optional(),
});

type AzureItem = z.infer<typeof ItemSchema>;

/**
 * The meters that are the same machine at a different risk, and the commitments
 * cloudmap cannot see. Word-bounded so a product merely containing the letters is
 * safe.
 */
const EXCLUDED_METERS = /\b(?:spot|low[ -]priority)\b/i;

/** Azure folds a tier quantity into the unit: "10 GB/Month" is ten, not one. */
const TIERED_UNIT = /^(\d+(?:\.\d+)?)\s+(.+)$/;

const fail = (message: string, cause?: unknown): never => {
  throw new CloudmapError(E_PRICE_SYNC_AZURE, message, cause === undefined ? undefined : { cause });
};

const realSleep: Sleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
};

/** The first page URL: one region, priced in euros at source. */
export const azureRegionQueryUrl = (region: string, endpoint: string = AZURE_RETAIL_ENDPOINT): string =>
  `${endpoint}?api-version=${encodeURIComponent(AZURE_API_VERSION)}&currencyCode=${encodeURIComponent("'EUR'")}&$filter=${encodeURIComponent(`armRegionName eq '${region}'`)}`;

/** `Retry-After` in milliseconds when the vendor gave one, else exponential backoff. */
const delayFor = (response: PriceHttpResponse, attempt: number, base: number, ceiling: number): number => {
  const retryAfter = Number(response.headers['retry-after']);
  const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : base * 2 ** (attempt - 1);
  return Math.min(wait, ceiling);
};

/** Whether this item is one of the duplicates that must never reach the output. */
const isExcluded = (item: AzureItem): boolean => {
  // A reservation or savings plan prices a commitment no inventory can observe.
  if (item.type !== 'Consumption') return true;
  if (item.reservationTerm !== undefined && item.reservationTerm !== null && item.reservationTerm !== '') return true;
  return EXCLUDED_METERS.test(`${item.skuName} ${item.meterName} ${item.productName}`);
};

const toEntry = (item: AzureItem, asOf: string): PriceEntry => {
  const tier = TIERED_UNIT.exec(item.unitOfMeasure);
  const quantity = tier === null ? 1 : Number(tier[1]);
  if (!Number.isFinite(quantity) || quantity <= 0) fail(`"${item.unitOfMeasure}" is not a unit of measure`);

  return {
    vendor: 'azure',
    service: item.serviceName,
    productFamily: item.serviceFamily,
    region: item.armRegionName,
    unit: tier === null ? item.unitOfMeasure : (tier[2] ?? item.unitOfMeasure),
    purchaseOption: PURCHASE_OPTION,
    // Per unit, not per tier: "10 GB/Month" at 0.95 is 0.095 a gigabyte-month.
    amount: item.retailPrice / quantity,
    attributes: {
      skuName: item.skuName,
      meterName: item.meterName,
      productName: item.productName,
      ...(item.armSkuName === undefined ? {} : { armSkuName: item.armSkuName }),
    },
    confidence: 'live',
    asOf: item.effectiveStartDate ?? asOf,
  };
};

/**
 * Reads every page of one region's retail prices.
 *
 * @throws CloudmapError `E_PRICE_SYNC_AZURE` when a page fails its shape or currency
 *   check, or when the endpoint throttles past `maxAttempts`. Nothing is returned
 *   partially: the rows are built in memory and handed over only once every page is in.
 */
export const loadAzureRetailPrices = async (options: AzureRetailOptions): Promise<AzureRetailResult> => {
  const sleep = options.sleep ?? realSleep;
  const minInterval = options.minIntervalMs ?? AZURE_MIN_INTERVAL_MS;
  const maxAttempts = options.maxAttempts ?? 6;
  const baseDelay = options.baseDelayMs ?? 1000;
  const maxDelay = options.maxDelayMs ?? 32_000;
  const maxPages = options.maxPages ?? 500;

  const prices: PriceEntry[] = [];
  const seen = new Set<string>();
  let url: string | undefined = azureRegionQueryUrl(options.region, options.endpoint ?? AZURE_RETAIL_ENDPOINT);
  let pages = 0;
  let items = 0;
  let excluded = 0;

  while (url !== undefined) {
    if (seen.has(url)) fail(`the endpoint returned a NextPageLink it had already served: ${url}`);
    seen.add(url);
    // Paced rather than discovered: the ceiling is about two requests a second.
    if (pages > 0 && minInterval > 0) await sleep(minInterval);

    let response: PriceHttpResponse | undefined;
    for (let attempt = 1; attempt <= maxAttempts && response === undefined; attempt += 1) {
      const answer = await options.client.get(url);
      if (!RETRYABLE.has(answer.status)) response = answer;
      else if (attempt === maxAttempts) fail(`the endpoint answered HTTP ${answer.status} on all ${maxAttempts} attempts for ${url}`);
      else await sleep(delayFor(answer, attempt, baseDelay, maxDelay));
    }
    if (response === undefined) fail(`no answer for ${url}`);
    if (response !== undefined && response.status !== 200) fail(`the endpoint answered HTTP ${response.status} for ${url}`);

    const parsed = PageSchema.safeParse(await response?.json());
    if (!parsed.success) {
      fail(`a retail price page is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
    }
    const page = parsed.success ? parsed.data : undefined;
    if (page === undefined) return fail('unreachable');
    if (page.BillingCurrency !== 'EUR') fail(`asked for EUR, the endpoint answered in ${page.BillingCurrency}`);

    for (const item of page.Items) {
      items += 1;
      if (item.currencyCode !== 'EUR') fail(`asked for EUR, an item is priced in ${item.currencyCode}`);
      if (item.armRegionName !== options.region) fail(`asked for ${options.region}, an item is for ${item.armRegionName}`);
      // Dropped HERE, before insert: downstream the duplicate looks like a real price.
      if (isExcluded(item)) excluded += 1;
      else prices.push(toEntry(item, options.asOf));
    }

    pages += 1;
    if (pages >= maxPages && page.NextPageLink !== undefined && page.NextPageLink !== null && page.NextPageLink !== '') {
      fail(`stopped after ${maxPages} pages for ${options.region}: the endpoint keeps offering another one`);
    }
    url = page.NextPageLink === undefined || page.NextPageLink === null || page.NextPageLink === '' ? undefined : page.NextPageLink;
  }

  return {
    catalogue: {
      $comment: `Azure Retail Prices, ${options.region}, ${pages} page(s), Spot and Low Priority meters excluded.`,
      version: 1,
      // Native, not converted: the endpoint is asked for EUR and answers in EUR.
      currency: 'EUR',
      asOf: options.asOf,
      confidence: 'live',
      prices,
    },
    pages,
    items,
    excluded,
  };
};
