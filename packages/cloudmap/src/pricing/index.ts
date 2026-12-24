// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/pricing` — estimated LIST PRICE, and an honest account of what
 * it cannot know.
 *
 * A cloud bill depends on usage no inventory can see: the gigabytes that left a NAT
 * gateway, the requests an ALB served, the GB-seconds a function burned. This subpath
 * therefore does not estimate a bill. It estimates the list price of the components
 * that ARE knowable from an inventory, and it says which is which everywhere:
 *
 *   - `confidence.ts`   the four tags — `live`, `static`, `usage`, `free` — and the
 *                       rule that a `usage` component contributes nothing to a total.
 *   - `price-source.ts` where a price comes from: a JSON catalogue (what
 *                       `cloudmap price sync` writes), a cache-then-fallback pair,
 *                       and the optional AWS Price List client behind a dynamic
 *                       import. A source that does not know answers `undefined`; it
 *                       never interpolates a neighbouring region or instance type.
 *   - `models.ts`       one declarative JSON file per kind, mapping `cost.hints` onto
 *                       the separately-priced components of that kind.
 *   - `estimate.ts`     the breakdown, its assumptions, and the roll-up that keeps
 *                       the usage-dependent and unpriced counts as first-class values.
 *   - `sources/`        the three `cloudmap price sync` loaders over the vendors'
 *                       own published catalogues. All take the host's HTTP client
 *                       as a parameter, so none can reach a vendor on its own.
 *                       AWS and Azure answer an anonymous GET; GCP's Cloud
 *                       Billing Catalog does not, and its loader degrades to "no
 *                       rows" rather than throwing when no credential is given.
 *
 * REFERENCES, READ AND NOT COPIED. The component decomposition follows the shape of
 * Infracost's cost components (Apache-2.0) and the declarative TOML resource files of
 * c3x (Apache-2.0). Neither project's code, rule tables or price data were taken, and
 * neither is a dependency of this package.
 *
 * SOURCES OF PRICES. The primaries are the vendors' own published catalogues: the
 * AWS Price List bulk offer files, the Azure Retail Prices API and the GCP Cloud
 * Billing Catalog API. The first two are credential-free; the third is not, which
 * is a fact about Google's front door rather than about the data behind it. A host that
 * already runs `c3xdev/c3x-pricing-api` (Apache-2.0) can wrap it as an alternate
 * `PriceSource` — it is an option, never a requirement. Infracost's own
 * `cloud-pricing-api` is NOT an option: that repository is deleted (HTTP 404) and
 * self-hosting moved behind Infracost's paid plan.
 *
 * NO NETWORK. Nothing in this subpath reaches a vendor on its own. `src/pricing/
 * no-network.test.ts` enforces that: rendering a map, or estimating from a synced
 * cache, performs no request. The one path that can is `awsPricingApiSource`, which
 * only `cloudmap price sync` constructs, and only after a cache miss.
 */
export {
  CONFIDENCES,
  CONFIDENCE_LABELS,
  USAGE_DEPENDS_TEXT,
  contributesToTotal,
  isPriced,
  weakest,
} from './confidence.js';
export type { Confidence } from './confidence.js';

export {
  CURRENCIES,
  E_PRICING_CATALOGUE_INVALID,
  E_PRICING_CLIENT_MISSING,
  E_PRICING_SOURCE_UNAVAILABLE,
  PRICE_VENDORS,
  PURCHASE_OPTION,
  awsPricingApiSource,
  cachedPriceSource,
  catalogueSource,
  loadAwsPricingClient,
  onDemandRate,
  parsePriceCatalogue,
  priceKey,
} from './price-source.js';
export type { Currency, PriceCatalogue, PriceEntry, PriceQuery, PriceQuote, PriceSource, PriceVendor } from './price-source.js';

export { COST_MODELS, CostModelSchema, HOURS_PER_MONTH, costModelFor, parseCostModel } from './models.js';
export type { AttributeSpec, CostComponentModel, CostModel, PriceSpec, QuantitySpec } from './models.js';

export { ASSUMPTIONS, E_PRICING_CURRENCY, NOT_PRICED_TEXT, estimate, formatMonthly, priceQueries, rollUp } from './estimate.js';
export type { ComponentBreakdown, Estimate, EstimateInput, PricedResource, RollUp, UsageDefault } from './estimate.js';

export { AWS_BULK_ORIGIN, AWS_FULL_OFFER_BYTES, E_PRICE_SYNC_AWS, E_PRICE_SYNC_FULL_OFFER, awsFullOfferUrl, loadAwsBulkPrices } from './sources/aws-bulk.js';
export type { AwsBulkOptions, AwsBulkResult, AwsBulkState, AwsServiceEtags } from './sources/aws-bulk.js';

export { AZURE_API_VERSION, AZURE_MIN_INTERVAL_MS, AZURE_RETAIL_ENDPOINT, E_PRICE_SYNC_AZURE, azureRegionQueryUrl, loadAzureRetailPrices } from './sources/azure-retail.js';
export type { AzureRetailOptions, AzureRetailResult } from './sources/azure-retail.js';

export {
  E_PRICE_SYNC_GCP,
  GCP_CATALOG_ENDPOINT,
  GCP_MIN_INTERVAL_MS,
  GCP_PAGE_SIZE,
  GCP_PRICED_SERVICES,
  gcpCredentialKind,
  loadGcpCatalogPrices,
} from './sources/gcp-catalog.js';
export type { GcpCatalogOptions, GcpCatalogResult, GcpCredentialKind } from './sources/gcp-catalog.js';

export { NOT_MODIFIED, headerOf } from './sources/http.js';
export type { PriceHttpClient, PriceHttpRequest, PriceHttpResponse, Sleep } from './sources/http.js';
