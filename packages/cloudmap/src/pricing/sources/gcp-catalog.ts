// SPDX-License-Identifier: MIT

/**
 * The GCP Cloud Billing Catalog loader — the third vendor, and the first one
 * that will not talk to an anonymous caller.
 *
 * THE API. `cloudbilling.googleapis.com/v1/services` lists every billable
 * Google service, and `/v1/services/{serviceId}/skus` lists that service's SKUs
 * with their region list and their rate. Both are read-only, both are public
 * DATA — this is the published list price, not an account's bill — but unlike
 * the AWS offer files and the Azure retail endpoint they are NOT credential
 * free: the API is behind Google's API-key / OAuth front door and answers
 * HTTP 403 to a bare request. So a credential is a deployment fact this loader
 * has to be told about, and {@link GcpCatalogOptions} takes either.
 *
 * WHAT HAPPENS WITH NO CREDENTIAL, AND WHY IT IS NOT AN ERROR. This runs inside
 * a weekly cron that syncs every vendor of every region in the fleet. A host
 * that has configured no GCP credential has not failed at anything, and an
 * exception here would cost AWS and Azure their sync for the week. The loader
 * therefore opens NO connection at all, returns an empty catalogue and says so
 * in `credential: 'none'` — a fact the caller can log once and report, rather
 * than a stack trace it has to catch. It is the one path in this file that does
 * not throw on a problem, because it is the one path where there is no problem.
 *
 * THE KEY GOES IN A URL, WHICH IS THE API'S CHOICE AND NOT OURS. `?key=` is how
 * Google documents an API key, and a query string is exactly the thing that
 * ends up in a proxy log. An OAuth access token (from ADC, a service account or
 * a metadata server) travels in an `Authorization` header instead and is
 * therefore PREFERRED: when a host configures both, the header wins and the key
 * reaches no URL. Nothing here obtains a token — that is the host's business,
 * and this package ships no Google SDK.
 *
 * CONVERTING NOTHING, DELIBERATELY. The API accepts `currencyCode` and will
 * happily answer in euros — by applying its own `currencyConversionRate` to a
 * USD list price. That is an exchange rate stored inside a price row, which is
 * the second staleness this catalogue refuses to carry (see `azure-retail.ts`:
 * Azure is EUR at source, and that is the whole difference). This loader asks
 * for no currency, stores the `currencyCode` the vendor stamped on the rate,
 * and REJECTS any row whose `currencyConversionRate` is not 1 — a converted
 * number wearing a vendor's name is worse than no number.
 *
 * WHAT IS DROPPED BEFORE ANYTHING IS STORED, mirroring the Azure loader's Spot
 * rule because Google publishes the same shape of trap:
 *   - `usageType` other than `OnDemand` — `Preemptible` is the same core priced
 *     as if it can be taken away, `Commit1Yr`/`Commit3Yr` price a commitment no
 *     inventory can observe, `Free` prices an allowance.
 *   - a SKU not sold in the region asked for, INCLUDING `global`: a global SKU
 *     stored per region would be re-stored for every region the fleet has, and
 *     each copy would claim to be a regional rate.
 *   - a SKU whose cheapest tier starts above zero usage: quoting a volume tier
 *     as the price of the first unit overstates every small estate.
 *
 * VERIFIED, OR NOTHING. Every page is schema-checked and the currency is checked
 * on every rate. A page that fails rejects the whole import, including the pages
 * already read: a half-imported price list is worse than none, because it looks
 * complete.
 */
import { z } from 'zod';

import { CloudmapError } from '../../errors.js';
import { CURRENCIES, PURCHASE_OPTION } from '../price-source.js';
import type { Currency, PriceCatalogue, PriceEntry } from '../price-source.js';

import type { PriceHttpClient, PriceHttpRequest, PriceHttpResponse, Sleep } from './http.js';

/** A page was unreadable, failed its shape check, or never stopped throttling. */
export const E_PRICE_SYNC_GCP = 'E_PRICE_SYNC_GCP';

/** The read-only Cloud Billing Catalog API. */
export const GCP_CATALOG_ENDPOINT = 'https://cloudbilling.googleapis.com/v1';

/** The maximum the API accepts; fewer pages is fewer round trips under quota. */
export const GCP_PAGE_SIZE = 5000;

/** Google's default quota is generous; 200 ms apart still stays well inside it. */
export const GCP_MIN_INTERVAL_MS = 200;

/**
 * The services worth downloading, by the display name the catalogue uses.
 *
 * NOT "EVERY SERVICE". Google bills well over two hundred of them, and a sync
 * that walked the lot would store millions of rows for products no map draws.
 * These three are what a blueprint can contain today — a machine, a managed
 * database, an object store — and the list is a parameter, so adding a fourth
 * is an option on the call rather than an edit here.
 */
export const GCP_PRICED_SERVICES: readonly string[] = Object.freeze(['Compute Engine', 'Cloud SQL', 'Cloud Storage']);

/** The one usage type cloudmap quotes; see the header for the other three. */
const ON_DEMAND_USAGE = 'OnDemand';

/** Statuses worth retrying: quota exhaustion, and a briefly unavailable backend. */
const RETRYABLE = Object.freeze(new Set([429, 503]));

/** Inputs of one region sync. */
export interface GcpCatalogOptions {
  /** Host-supplied transport; this module never opens a connection itself. */
  readonly client: PriceHttpClient;
  /** A GCP region name, e.g. `europe-west1`. */
  readonly region: string;
  /** Catalogue-level timestamp. Rows carry their SKU's effective time. */
  readonly asOf: string;
  /**
   * An API key, sent as `?key=`. Used only when no {@link accessToken} is given,
   * because a query string reaches logs a header does not.
   */
  readonly apiKey?: string;
  /** An OAuth access token (ADC, service account, metadata server). Preferred. */
  readonly accessToken?: string;
  /** Service display names to read. Defaults to {@link GCP_PRICED_SERVICES}. */
  readonly services?: readonly string[];
  /** Overridable for a mirror. Defaults to {@link GCP_CATALOG_ENDPOINT}. */
  readonly endpoint?: string;
  /** Injected so a backoff can be proved without spending the wall clock. */
  readonly sleep?: Sleep;
  /** Pace between requests. Defaults to {@link GCP_MIN_INTERVAL_MS}. */
  readonly minIntervalMs?: number;
  /** Tries per page before giving up. Defaults to 6. */
  readonly maxAttempts?: number;
  /** Delay for the first retry when the vendor sends no `Retry-After`. */
  readonly baseDelayMs?: number;
  /** Ceiling on one backoff wait. */
  readonly maxDelayMs?: number;
  /** Stops a malformed `nextPageToken` chain from running forever. */
  readonly maxPages?: number;
}

/** How a request was authorised. `none` means nothing was read at all. */
export type GcpCredentialKind = 'api-key' | 'access-token' | 'none';

/** What one region sync produced. */
export interface GcpCatalogResult {
  /** Rows for the region, in vendor order, in the currency the vendor published. */
  readonly catalogue: PriceCatalogue;
  /** Which credential authorised the read, or `none` — see the file header. */
  readonly credential: GcpCredentialKind;
  /** Service display names actually read, in catalogue order. */
  readonly services: readonly string[];
  /** Pages actually read, across the service list and every SKU list. */
  readonly pages: number;
  /** SKUs the vendor returned, before filtering. */
  readonly skus: number;
  /** SKUs dropped: another usage type, another region, or no entry-tier rate. */
  readonly excluded: number;
}

const ServiceSchema = z.object({
  name: z.string().min(1),
  serviceId: z.string().min(1),
  displayName: z.string().min(1),
});

const ServicePageSchema = z.object({
  services: z.array(ServiceSchema).default([]),
  nextPageToken: z.string().nullish(),
});

const MoneySchema = z.object({
  currencyCode: z.string().min(1),
  /** int64, so the API sends it as a string. */
  units: z.string().default('0'),
  nanos: z.number().int().default(0),
});

const SkuSchema = z.object({
  skuId: z.string().min(1),
  description: z.string().min(1),
  category: z.object({
    serviceDisplayName: z.string().min(1),
    resourceFamily: z.string().min(1),
    resourceGroup: z.string().min(1),
    usageType: z.string().min(1),
  }),
  serviceRegions: z.array(z.string().min(1)).default([]),
  pricingInfo: z
    .array(
      z.object({
        effectiveTime: z.string().min(1).optional(),
        currencyConversionRate: z.number().optional(),
        pricingExpression: z.object({
          usageUnit: z.string().min(1),
          tieredRates: z
            .array(
              z.object({
                startUsageAmount: z.number().nonnegative().default(0),
                unitPrice: MoneySchema,
              }),
            )
            .default([]),
        }),
      }),
    )
    .default([]),
});

const SkuPageSchema = z.object({
  skus: z.array(SkuSchema).default([]),
  nextPageToken: z.string().nullish(),
});

type GcpSku = z.infer<typeof SkuSchema>;

const fail = (message: string, cause?: unknown): never => {
  throw new CloudmapError(E_PRICE_SYNC_GCP, message, cause === undefined ? undefined : { cause });
};

const realSleep: Sleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
};

/** `Retry-After` in milliseconds when the vendor gave one, else exponential backoff. */
const delayFor = (response: PriceHttpResponse, attempt: number, base: number, ceiling: number): number => {
  const retryAfter = Number(response.headers['retry-after']);
  const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : base * 2 ** (attempt - 1);
  return Math.min(wait, ceiling);
};

/** A non-empty string, or nothing — the shape both credentials arrive in. */
const given = (value: string | undefined): string | undefined => (value === undefined || value.trim() === '' ? undefined : value.trim());

/**
 * Which credential this run will use.
 *
 * The token wins over the key on purpose: see the header. Exported because the
 * host asks the same question to decide whether to attempt the region at all.
 */
export const gcpCredentialKind = (options: { readonly apiKey?: string; readonly accessToken?: string }): GcpCredentialKind => {
  if (given(options.accessToken) !== undefined) return 'access-token';
  return given(options.apiKey) === undefined ? 'none' : 'api-key';
};

/** `units` + `nanos` as one number, e.g. `0` + `31_611_000` → `0.031611`. */
const moneyOf = (money: z.infer<typeof MoneySchema>): number => {
  const units = Number(money.units);
  if (!Number.isFinite(units)) fail(`"${money.units}" is not a whole-unit price`);
  return units + money.nanos / 1_000_000_000;
};

/** Whether this SKU is one of the rows that must never reach the output. */
const isExcluded = (sku: GcpSku, region: string): boolean => {
  if (sku.category.usageType !== ON_DEMAND_USAGE) return true;
  // ONE MEMBERSHIP TEST COVERS TWO RULES: a SKU sold in another region, and a
  // `global` one — `serviceRegions: ['global']` does not contain this region,
  // and storing it here would re-store the same row for every region the fleet
  // has, each copy claiming to be a regional rate.
  if (!sku.serviceRegions.includes(region)) return true;
  const pricing = sku.pricingInfo[sku.pricingInfo.length - 1];
  // No rate that starts at zero usage means no price for the first unit.
  return pricing === undefined || !pricing.pricingExpression.tieredRates.some((rate) => rate.startUsageAmount === 0);
};

/** One SKU to an entry. The caller has already established it is not excluded. */
const toEntry = (sku: GcpSku, region: string, asOf: string): PriceEntry => {
  // The list is ordered oldest first; the price in force is the last one.
  const pricing = sku.pricingInfo[sku.pricingInfo.length - 1];
  if (pricing === undefined) return fail(`${sku.skuId} has no pricing information`);

  const rate = pricing.pricingExpression.tieredRates.find((tier) => tier.startUsageAmount === 0);
  if (rate === undefined) return fail(`${sku.skuId} has no rate starting at zero usage`);

  // NOT 1 MEANS GOOGLE DID THE CONVERSION. Storing that would put an exchange
  // rate — with its own staleness — inside a row the estimator sums blindly.
  const conversion = pricing.currencyConversionRate ?? 1;
  if (conversion !== 1) fail(`${sku.skuId} is priced through a currency conversion rate of ${conversion}; this catalogue stores what the vendor publishes`);

  const amount = moneyOf(rate.unitPrice);
  if (!Number.isFinite(amount) || amount < 0) fail(`${sku.skuId} has no readable price`);

  return {
    vendor: 'gcp',
    service: sku.category.serviceDisplayName,
    productFamily: sku.category.resourceFamily,
    region,
    unit: pricing.pricingExpression.usageUnit,
    purchaseOption: PURCHASE_OPTION,
    amount,
    attributes: {
      skuId: sku.skuId,
      description: sku.description,
      // The nearest thing GCP publishes to a machine family or a disk type:
      // `N2Standard`, `PDStandard`, `RegionalStorage`. It is the vendor's own
      // grouping rather than a string this loader parsed out of a description.
      resourceGroup: sku.category.resourceGroup,
      usageType: sku.category.usageType,
    },
    confidence: 'live',
    asOf: pricing.effectiveTime ?? asOf,
  };
};

/** The currency every rate of a SKU is stamped with, once it is known to agree. */
const currencyOf = (sku: GcpSku): string => {
  const pricing = sku.pricingInfo[sku.pricingInfo.length - 1];
  return pricing?.pricingExpression.tieredRates.find((tier) => tier.startUsageAmount === 0)?.unitPrice.currencyCode ?? '';
};

/** One paged read: a URL, its credential, and the pacing the caller shares. */
interface Reader {
  readonly client: PriceHttpClient;
  readonly sleep: Sleep;
  readonly minInterval: number;
  readonly maxAttempts: number;
  readonly baseDelay: number;
  readonly maxDelay: number;
  readonly maxPages: number;
  readonly request: PriceHttpRequest | undefined;
  /** Mutable only inside {@link loadGcpCatalogPrices}; counts every page read. */
  count: () => void;
  pages: () => number;
}

/** GETs one URL, retrying only what is worth retrying, and returns its JSON. */
const readPage = async (reader: Reader, url: string): Promise<unknown> => {
  if (reader.pages() > 0 && reader.minInterval > 0) await reader.sleep(reader.minInterval);
  if (reader.pages() >= reader.maxPages) fail(`stopped after ${reader.maxPages} pages: the API keeps offering another one`);

  let response: PriceHttpResponse | undefined;
  for (let attempt = 1; attempt <= reader.maxAttempts && response === undefined; attempt += 1) {
    const answer = await reader.client.get(url, reader.request);
    if (!RETRYABLE.has(answer.status)) response = answer;
    else if (attempt === reader.maxAttempts) fail(`the API answered HTTP ${answer.status} on all ${reader.maxAttempts} attempts for ${url}`);
    else await reader.sleep(delayFor(answer, attempt, reader.baseDelay, reader.maxDelay));
  }
  if (response === undefined) return fail(`no answer for ${url}`);
  if (response.status !== 200) fail(`the API answered HTTP ${response.status} for ${url}`);

  reader.count();
  return await response.json();
};

/** The query string shared by both endpoints: page size, page token, API key. */
const query = (pageToken: string | undefined, apiKey: string | undefined): string => {
  const parts = [`pageSize=${GCP_PAGE_SIZE}`];
  if (pageToken !== undefined && pageToken !== '') parts.push(`pageToken=${encodeURIComponent(pageToken)}`);
  if (apiKey !== undefined) parts.push(`key=${encodeURIComponent(apiKey)}`);
  return parts.join('&');
};

/**
 * Reads one GCP region's catalogue.
 *
 * @throws CloudmapError `E_PRICE_SYNC_GCP` when a page fails its shape check,
 *   when a rate is converted or in a second currency, or when the API throttles
 *   past `maxAttempts`. NEVER for a missing credential: that answers an empty
 *   catalogue with `credential: 'none'`, so one unconfigured vendor cannot cost
 *   the others their weekly sync.
 */
export const loadGcpCatalogPrices = async (options: GcpCatalogOptions): Promise<GcpCatalogResult> => {
  const credential = gcpCredentialKind(options);
  const wanted = options.services ?? GCP_PRICED_SERVICES;

  if (credential === 'none') {
    return {
      catalogue: {
        $comment: 'GCP Cloud Billing Catalog: no API key or access token is configured, so no rows were read.',
        version: 1,
        // Nothing was read, so nothing is denominated; USD is the API's own
        // default and the value is inert while `prices` is empty.
        currency: 'USD',
        asOf: options.asOf,
        confidence: 'live',
        prices: [],
      },
      credential,
      services: [],
      pages: 0,
      skus: 0,
      excluded: 0,
    };
  }

  const endpoint = options.endpoint ?? GCP_CATALOG_ENDPOINT;
  const token = given(options.accessToken);
  const apiKey = token === undefined ? given(options.apiKey) : undefined;
  let pages = 0;
  const reader: Reader = {
    client: options.client,
    sleep: options.sleep ?? realSleep,
    minInterval: options.minIntervalMs ?? GCP_MIN_INTERVAL_MS,
    maxAttempts: options.maxAttempts ?? 6,
    baseDelay: options.baseDelayMs ?? 1000,
    maxDelay: options.maxDelayMs ?? 32_000,
    maxPages: options.maxPages ?? 200,
    request: token === undefined ? undefined : { headers: { authorization: `Bearer ${token}` } },
    count: () => {
      pages += 1;
    },
    pages: () => pages,
  };

  const seen = new Set<string>();
  const follow = async (url: string): Promise<unknown> => {
    if (seen.has(url)) fail(`the API returned a nextPageToken it had already served: ${url}`);
    seen.add(url);
    return await readPage(reader, url);
  };

  // ── The service list, which is also the product list ──────────────────────
  const matched: { readonly serviceId: string; readonly displayName: string }[] = [];
  let servicesToken: string | undefined = '';
  while (servicesToken !== undefined) {
    const parsed = ServicePageSchema.safeParse(await follow(`${endpoint}/services?${query(servicesToken, apiKey)}`));
    if (!parsed.success) fail(`a service page is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
    const page = parsed.success ? parsed.data : undefined;
    if (page === undefined) return fail('unreachable');
    for (const service of page.services) {
      if (wanted.includes(service.displayName)) matched.push({ serviceId: service.serviceId, displayName: service.displayName });
    }
    servicesToken = page.nextPageToken === undefined || page.nextPageToken === null || page.nextPageToken === '' ? undefined : page.nextPageToken;
  }

  // ── The SKUs of each matched service ──────────────────────────────────────
  const prices: PriceEntry[] = [];
  let currency: string | undefined;
  let skus = 0;
  let excluded = 0;

  for (const service of matched) {
    let skuToken: string | undefined = '';
    while (skuToken !== undefined) {
      const parsed = SkuPageSchema.safeParse(await follow(`${endpoint}/services/${encodeURIComponent(service.serviceId)}/skus?${query(skuToken, apiKey)}`));
      if (!parsed.success) {
        fail(`a SKU page of ${service.displayName} is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
      }
      const page = parsed.success ? parsed.data : undefined;
      if (page === undefined) return fail('unreachable');

      for (const sku of page.skus) {
        skus += 1;
        // Dropped HERE, before insert: downstream a preemptible core looks
        // exactly like a cheap one.
        if (isExcluded(sku, options.region)) {
          excluded += 1;
          continue;
        }
        const stamped = currencyOf(sku);
        if (currency === undefined) currency = stamped;
        else if (stamped !== currency) fail(`the catalogue answered in both ${currency} and ${stamped}; a mixed catalogue cannot be rolled up`);
        prices.push(toEntry(sku, options.region, options.asOf));
      }

      skuToken = page.nextPageToken === undefined || page.nextPageToken === null || page.nextPageToken === '' ? undefined : page.nextPageToken;
    }
  }

  // Stored, never converted — and only a currency the estimator can roll up.
  const published = currency ?? 'USD';
  if (!CURRENCIES.includes(published as Currency)) fail(`the catalogue is published in ${published}, which this engine does not store`);

  return {
    catalogue: {
      $comment: `GCP Cloud Billing Catalog, ${options.region}, ${matched.map((service) => service.displayName).join(', ') || 'no priced service'}; non-on-demand SKUs excluded.`,
      version: 1,
      currency: published as Currency,
      asOf: options.asOf,
      confidence: 'live',
      prices,
    },
    credential,
    services: matched.map((service) => service.displayName),
    pages,
    skus,
    excluded,
  };
};
