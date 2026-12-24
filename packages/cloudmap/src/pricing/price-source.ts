// SPDX-License-Identifier: MIT

/**
 * Where a price comes from, and the one shape the estimator asks it for.
 *
 * A `PriceSource` answers ONE question — what does the vendor's public list charge
 * for this product, in this region, per this unit — and answers `undefined` when it
 * does not know. It never interpolates, never averages two regions and never
 * substitutes a neighbouring instance type: a missing row is reported as unpriced,
 * which the roll-up counts, because a plausible wrong price is worse than a gap.
 *
 * Three implementations are expected, and only the first two live here:
 *   - {@link catalogueSource} over a JSON catalogue — what `cloudmap price sync`
 *     writes to disk, and what the tests use as recorded fixtures.
 *   - {@link cachedPriceSource}, cache first and a fallback only on a miss.
 *   - a `PostgresPriceSource` inside Mihari, over the global `cloudmap_prices`
 *     table, which is the host's code and not the engine's.
 *
 * ALTERNATE SOURCE. `c3xdev/c3x-pricing-api` (Apache-2.0) exposes the same public
 * catalogues over GraphQL and can be wrapped as a `PriceSource` by a host that
 * already runs it; it is an option, never a requirement, and the engine depends on
 * nothing of it. Infracost's own `cloud-pricing-api` is NOT an option: that
 * repository is deleted (HTTP 404) and self-hosting moved behind a paid plan.
 */
import { z } from 'zod';

import { CloudmapError } from '../errors.js';

import type { Confidence } from './confidence.js';

/** No catalogue was reachable and the caller asked for a hard failure. */
export const E_PRICING_SOURCE_UNAVAILABLE = 'E_PRICING_SOURCE_UNAVAILABLE';
/** The optional `@aws-sdk/client-pricing` is not installed in this host. */
export const E_PRICING_CLIENT_MISSING = 'E_PRICING_CLIENT_MISSING';
/** A price catalogue failed its schema. */
export const E_PRICING_CATALOGUE_INVALID = 'E_PRICING_CATALOGUE_INVALID';

/**
 * Vendors whose public catalogues this engine can read.
 *
 * `gcp` joined the list with `sources/gcp-catalog.ts`. It is the one vendor
 * whose catalogue needs a credential, and the loader degrades to "no rows"
 * rather than throwing when none is configured — so membership here means
 * "there is a loader", never "this host can reach it".
 */
export const PRICE_VENDORS = Object.freeze(['aws', 'azure', 'gcp'] as const);
export type PriceVendor = (typeof PRICE_VENDORS)[number];

/**
 * Currencies a catalogue may be denominated in.
 *
 * STORED AS PUBLISHED, CONVERTED NEVER. AWS offer files are USD; the Azure
 * retail endpoint is asked for EUR and answers natively in EUR; GCP's catalogue
 * stamps each rate with its own `currencyCode` and is stored as it comes. An
 * exchange rate is a second external dependency that is wrong the moment it is
 * stored, so the READ derives the currency from the rows instead.
 */
export const CURRENCIES = Object.freeze(['USD', 'EUR'] as const);
export type Currency = (typeof CURRENCIES)[number];

/**
 * The only purchase option cloudmap prices. Reserved instances, savings plans and
 * spot are deliberately absent: cloudmap cannot see a customer's commitments, and
 * pricing as if it could would understate every bill it touches.
 */
export const PURCHASE_OPTION = 'on_demand';

/** One question for a price source. */
export interface PriceQuery {
  readonly vendor: PriceVendor;
  readonly service: string;
  readonly productFamily: string;
  readonly region: string;
  readonly unit: string;
  readonly purchaseOption: typeof PURCHASE_OPTION;
  /** Product attributes that must match exactly; the catalogue row may carry more. */
  readonly attributes: Readonly<Record<string, string>>;
}

/** One answer. `confidence` is `live` or `static` — a source never invents `usage`. */
export interface PriceQuote {
  readonly amount: number;
  readonly currency: Currency;
  readonly unit: string;
  readonly confidence: Extract<Confidence, 'live' | 'static'>;
  /** When the catalogue row was published, so a stale price can be shown as stale. */
  readonly asOf: string;
  readonly sourceId: string;
}

/** A place prices come from. */
export interface PriceSource {
  readonly id: string;
  readonly getPrice: (query: PriceQuery) => Promise<PriceQuote | undefined>;
}

const PriceEntrySchema = z.object({
  vendor: z.enum(PRICE_VENDORS),
  service: z.string().min(1),
  productFamily: z.string().min(1),
  region: z.string().min(1),
  unit: z.string().min(1),
  purchaseOption: z.literal(PURCHASE_OPTION).default(PURCHASE_OPTION),
  amount: z.number().nonnegative(),
  attributes: z.record(z.string(), z.string()).default({}),
  confidence: z.enum(['live', 'static']).optional(),
  asOf: z.string().min(1).optional(),
});

/** One row of a catalogue. */
export type PriceEntry = z.infer<typeof PriceEntrySchema>;

const PriceCatalogueSchema = z.object({
  $comment: z.string().optional(),
  version: z.literal(1).default(1),
  currency: z.enum(CURRENCIES),
  asOf: z.string().min(1),
  /** Catalogue-wide default; a row may override it. */
  confidence: z.enum(['live', 'static']).default('static'),
  prices: z.array(PriceEntrySchema),
});

/** A JSON price catalogue: what `cloudmap price sync` writes, and what tests record. */
export type PriceCatalogue = z.infer<typeof PriceCatalogueSchema>;

/**
 * Parses a catalogue read from disk or from a host.
 *
 * A catalogue is external data — a file an operator can edit and a sync can
 * truncate — so it is validated at the boundary rather than trusted.
 *
 * @throws CloudmapError `E_PRICING_CATALOGUE_INVALID` with the zod report.
 */
export const parsePriceCatalogue = (input: unknown): PriceCatalogue => {
  const parsed = PriceCatalogueSchema.safeParse(input);
  if (!parsed.success) {
    throw new CloudmapError(E_PRICING_CATALOGUE_INVALID, `price catalogue is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  return parsed.data;
};

/**
 * The canonical cache key of a query: attributes sorted, so two callers spelling the
 * same product in a different key order share one cache entry instead of two.
 */
export const priceKey = (query: PriceQuery): string => {
  const attributes = Object.keys(query.attributes)
    .sort()
    .map((key) => `${key}=${query.attributes[key] ?? ''}`)
    .join(',');
  return [query.vendor, query.service, query.productFamily, query.region, query.purchaseOption, query.unit, attributes].join('|');
};

/** Whether `entry` answers `query`: every asked attribute present and equal. */
const matches = (entry: PriceEntry, query: PriceQuery): boolean => {
  if (entry.vendor !== query.vendor || entry.service !== query.service) return false;
  if (entry.productFamily !== query.productFamily || entry.region !== query.region) return false;
  if (entry.unit !== query.unit || entry.purchaseOption !== query.purchaseOption) return false;
  return Object.entries(query.attributes).every(([key, value]) => entry.attributes[key] === value);
};

/**
 * A source over a parsed catalogue. Deterministic: rows are scanned in file order
 * and the first match wins, so the same file always yields the same price.
 *
 * @param catalogue - parsed by {@link parsePriceCatalogue}.
 * @param options - `id` names the source in every quote it emits.
 */
export const catalogueSource = (catalogue: PriceCatalogue, options: { readonly id: string }): PriceSource => ({
  id: options.id,
  getPrice: async (query: PriceQuery): Promise<PriceQuote | undefined> => {
    const entry = catalogue.prices.find((candidate) => matches(candidate, query));
    if (entry === undefined) return await Promise.resolve(undefined);
    return await Promise.resolve({
      amount: entry.amount,
      currency: catalogue.currency,
      unit: entry.unit,
      confidence: entry.confidence ?? catalogue.confidence,
      asOf: entry.asOf ?? catalogue.asOf,
      sourceId: options.id,
    });
  },
});

/**
 * Cache first, fallback only on a miss — the shape `cloudmap price` uses so a normal
 * estimate touches nothing but the JSON file on disk.
 *
 * @param options - `cache` is consulted first; `fallback` is asked only when the
 *   cache has no row, and may be omitted entirely (then a miss stays a miss).
 */
export const cachedPriceSource = (options: {
  readonly cache: PriceSource;
  readonly fallback?: PriceSource | undefined;
}): PriceSource => ({
  id: options.fallback === undefined ? options.cache.id : `${options.cache.id}+${options.fallback.id}`,
  getPrice: async (query: PriceQuery): Promise<PriceQuote | undefined> => {
    const cached = await options.cache.getPrice(query);
    if (cached !== undefined) return cached;
    return options.fallback === undefined ? undefined : await options.fallback.getPrice(query);
  },
});

/** The optional AWS Price List client. Loaded by specifier, never bundled. */
const AWS_PRICING_MODULE = '@aws-sdk/client-pricing';

/** The slice of `@aws-sdk/client-pricing` this module uses. */
interface AwsPricingModule {
  readonly PricingClient: new (config: { readonly region: string }) => {
    send: (command: unknown) => Promise<{ readonly PriceList?: readonly string[] | undefined }>;
    destroy?: () => void;
  };
  readonly GetProductsCommand: new (input: Record<string, unknown>) => unknown;
}

/**
 * Loads the optional AWS Price List client.
 *
 * It is an optional peer on purpose: the engine ships no AWS SDK, a browser bundle
 * of `./pricing` must not pull one in, and the client is reached on ONE path only —
 * an explicit `cloudmap price sync` that missed its cache.
 *
 * @throws CloudmapError `E_PRICING_CLIENT_MISSING` when it is not installed.
 */
export const loadAwsPricingClient = async (): Promise<AwsPricingModule> => {
  try {
    // `@vite-ignore`: an optional dependency must not be statically analysed by a
    // bundler. Without it Vite fails the whole transform of any app that imports
    // `./pricing`, instead of letting this try/catch degrade at runtime. Same
    // wiring as layout/fallback-dagre.ts and render/png.ts. The specifier is also
    // held in a constant because this repository never installs the package, and a
    // literal would make `tsc` demand type declarations that are not there.
    const module: unknown = await import(/* @vite-ignore */ AWS_PRICING_MODULE);
    const candidate = (module as { default?: unknown }).default ?? module;
    const typed = candidate as Partial<AwsPricingModule>;
    if (typeof typed.PricingClient !== 'function' || typeof typed.GetProductsCommand !== 'function') {
      throw new Error('unexpected @aws-sdk/client-pricing module shape');
    }
    return typed as AwsPricingModule;
  } catch (cause) {
    throw new CloudmapError(
      E_PRICING_CLIENT_MISSING,
      'The AWS Price List client is not installed (npm i @aws-sdk/client-pricing). Run "cloudmap price sync" on a machine that has it, or ship the JSON cache.',
      { cause },
    );
  }
};

/** The on-demand rate of one AWS offer document, or `undefined` when it has none. */
export const onDemandRate = (offer: unknown): { readonly amount: number; readonly unit: string } | undefined => {
  const terms = (offer as { terms?: { OnDemand?: Record<string, { priceDimensions?: Record<string, { pricePerUnit?: Record<string, string>; unit?: string }> }> } }).terms;
  for (const term of Object.values(terms?.OnDemand ?? {})) {
    for (const dimension of Object.values(term.priceDimensions ?? {})) {
      const raw = dimension.pricePerUnit?.['USD'];
      const amount = raw === undefined ? Number.NaN : Number.parseFloat(raw);
      if (Number.isFinite(amount)) return { amount, unit: dimension.unit ?? '' };
    }
  }
  return undefined;
};

/**
 * The cache-miss source: one `GetProducts` call per query, USD, on-demand only.
 *
 * This is the ONLY code in the subpath that can reach a vendor, it is never
 * constructed by {@link catalogueSource} or by the estimator, and `cloudmap price`
 * builds it only under an explicit `sync`. Nothing renders a map through it.
 *
 * @param options - `apiRegion` is where the Price List API itself is called (it is
 *   not the region being priced); `asOf` stamps the quotes.
 */
export const awsPricingApiSource = (options: { readonly apiRegion?: string; readonly asOf: string }): PriceSource => ({
  id: 'aws-price-list-api',
  getPrice: async (query: PriceQuery): Promise<PriceQuote | undefined> => {
    if (query.vendor !== 'aws') return undefined;
    const { PricingClient, GetProductsCommand } = await loadAwsPricingClient();
    const client = new PricingClient({ region: options.apiRegion ?? 'eu-central-1' });
    try {
      const filters = [
        { Type: 'TERM_MATCH', Field: 'regionCode', Value: query.region },
        { Type: 'TERM_MATCH', Field: 'productFamily', Value: query.productFamily },
        ...Object.entries(query.attributes).map(([Field, Value]) => ({ Type: 'TERM_MATCH', Field, Value })),
      ];
      const response = await client.send(new GetProductsCommand({ ServiceCode: query.service, Filters: filters, MaxResults: 1 }));
      const [first] = response.PriceList ?? [];
      if (first === undefined) return undefined;
      const rate = onDemandRate(JSON.parse(first));
      if (rate === undefined) return undefined;
      return { amount: rate.amount, currency: 'USD', unit: rate.unit === '' ? query.unit : rate.unit, confidence: 'live', asOf: options.asOf, sourceId: 'aws-price-list-api' };
    } finally {
      client.destroy?.();
    }
  },
});
