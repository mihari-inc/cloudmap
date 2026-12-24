// SPDX-License-Identifier: MIT

/**
 * The AWS Price List bulk loader, and the one number that dictates its whole shape.
 *
 * WHY THIS DOES NOT JUST DOWNLOAD THE OFFER FILE. The obvious route —
 * `offers/v1.0/aws/AmazonEC2/current/index.json`, parse, filter — is not available at
 * any budget: that single file is **9,071,234,824 bytes**. It cannot be buffered, it
 * cannot be `JSON.parse`d, and pulling nine gigabytes per sync to keep a few thousand
 * rates would be indefensible even if it could. Do not "simplify" this module back
 * into one request; the loader actively refuses to build that URL
 * ({@link E_PRICE_SYNC_FULL_OFFER}) so a later edit fails loudly instead of quietly
 * costing nine gigabytes.
 *
 * THE ROUTE. Per service: read `current/region_index.json` (tens of kilobytes), take
 * the entry for the one region asked for, swap its `index.json` for the sibling
 * `index.csv`, and STREAM that, filtering rows as they arrive so the body is never
 * held whole. For `AmazonEC2` in one region the on-demand filter — Linux, Shared
 * tenancy, `CapacityStatus = Used`, `Pre Installed S/W = NA` — leaves roughly 1,204
 * rows out of the hundreds of thousands the file carries: every other row is a
 * different operating system, a reserved term, a dedicated host or an unused capacity
 * reservation, and none of them is a price cloudmap may quote.
 *
 * FRESHNESS IS PER SERVICE. AWS republishes each service file independently and NOT
 * atomically: `AmazonEC2` can move today while `AmazonS3` has not moved since last
 * month. A single global "last synced" timestamp would therefore mark every service
 * fresh the moment any one of them moved. So the ETag is kept per service file
 * ({@link AwsBulkState}), the conditional request is per service, and every row is
 * dated by the publication date of ITS OWN service file rather than by the run.
 *
 * VERIFIED, OR NOTHING. A CSV missing a column this loader must read, a row whose
 * price is not a number, a row from another region, a currency that is not USD — any
 * of these rejects the whole import. Rows are collected and returned only at the end,
 * so a failure half way through imports nothing: a half-imported price list is worse
 * than none, because it looks complete.
 *
 * AWS bulk offer files are USD. Conversion is the caller's problem, deliberately: an
 * exchange rate has its own staleness and does not belong inside a price loader.
 */
import { z } from 'zod';

import { CloudmapError } from '../../errors.js';
import { PURCHASE_OPTION } from '../price-source.js';
import type { PriceCatalogue, PriceEntry } from '../price-source.js';

import { NOT_MODIFIED, headerOf } from './http.js';
import type { PriceHttpClient } from './http.js';

/** A service file was unreadable, or failed its shape check. */
export const E_PRICE_SYNC_AWS = 'E_PRICE_SYNC_AWS';
/** Something tried to address the multi-gigabyte full offer file. */
export const E_PRICE_SYNC_FULL_OFFER = 'E_PRICE_SYNC_FULL_OFFER';

/** The public, credential-free Price List host. */
export const AWS_BULK_ORIGIN = 'https://pricing.us-east-1.amazonaws.com';

/** Bytes of `AmazonEC2/current/index.json`, quoted so the reason stays visible. */
export const AWS_FULL_OFFER_BYTES = 9_071_234_824;

/** The URL this loader must never request, exported so tests can name it. */
export const awsFullOfferUrl = (service: string, origin: string = AWS_BULK_ORIGIN): string =>
  `${origin}/offers/v1.0/aws/${service}/current/index.json`;

/** ETags of one service's two files. Absent means "never synced". */
export interface AwsServiceEtags {
  /** `current/region_index.json` for this service. */
  readonly index?: string;
  /** The per-region CSV for this service. */
  readonly csv?: string;
}

/** What a caller stores between runs so an unchanged service is not re-read. */
export interface AwsBulkState {
  readonly etags: Readonly<Record<string, AwsServiceEtags>>;
}

/** Inputs of one sync. */
export interface AwsBulkOptions {
  /** Host-supplied transport; this module never opens a connection itself. */
  readonly client: PriceHttpClient;
  /** One AWS region code, e.g. `eu-west-1`. A sync is per region by design. */
  readonly region: string;
  /** Offer codes, e.g. `AmazonEC2`, `AmazonS3`, `AWSELB`. */
  readonly services: readonly string[];
  /** State from the previous run, for the conditional requests. */
  readonly state?: AwsBulkState;
  /** Catalogue-level timestamp of this run. Rows carry their own. */
  readonly asOf: string;
  /** Overridable for a mirror. Defaults to {@link AWS_BULK_ORIGIN}. */
  readonly origin?: string;
}

/** What one sync produced, and which services it actually had to read. */
export interface AwsBulkResult {
  /**
   * Rows of the FRESH services only. A caller merges these over what it already has,
   * keyed by service: an unchanged service keeps the rows it was given last time.
   */
  readonly catalogue: PriceCatalogue;
  /** Carry this to the next run. */
  readonly state: AwsBulkState;
  /** Services re-read this run. */
  readonly fresh: readonly string[];
  /** Services the vendor said had not moved. */
  readonly unchanged: readonly string[];
  /** Services that publish nothing for this region. */
  readonly absent: readonly string[];
}

const RegionIndexSchema = z.object({
  publicationDate: z.string().min(1).optional(),
  offerCode: z.string().min(1).optional(),
  regions: z.record(
    z.string(),
    z.object({
      regionCode: z.string().min(1).optional(),
      currentVersionUrl: z.string().min(1),
    }),
  ),
});

/** The family whose rows need the on-demand attribute filter below. */
const COMPUTE_INSTANCE = 'Compute Instance';

/**
 * The only combination cloudmap quotes. Every other value of these four columns is a
 * different product sharing an instance type: a Windows licence, a dedicated host, a
 * bundled database, or capacity reserved and not running.
 */
const COMPUTE_INSTANCE_FILTER: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['Operating System', 'Linux'],
  ['Tenancy', 'Shared'],
  ['Pre Installed S/W', 'NA'],
  ['CapacityStatus', 'Used'],
]);

/** Cost-model attribute name to the CSV column that carries it. */
const ATTRIBUTE_COLUMNS: Readonly<Record<string, string>> = Object.freeze({
  instanceType: 'Instance Type',
  operatingSystem: 'Operating System',
  tenancy: 'Tenancy',
  preInstalledSw: 'Pre Installed S/W',
  capacitystatus: 'CapacityStatus',
  usagetype: 'usageType',
  group: 'Group',
  storageClass: 'Storage Class',
  volumeApiName: 'Volume API Name',
  volumeType: 'Volume Type',
  databaseEngine: 'Database Engine',
  deploymentOption: 'Deployment Option',
  transferType: 'Transfer Type',
});

/** Columns without which a CSV cannot be read at all. */
const REQUIRED_COLUMNS = Object.freeze(['SKU', 'TermType', 'Unit', 'PricePerUnit', 'Currency', 'Product Family']);

/**
 * AWS prefixes a usage type with a short region code everywhere except us-east-1, so
 * the same meter reads `EUW1-NatGateway-Hours` in Ireland and `NatGateway-Hours` in
 * Virginia. Cost models name the unprefixed meter, so the prefix is stripped. The
 * pattern needs two or more CONSECUTIVE capitals before the dash, which `EUW1-` and
 * `APS3-` have and `NatGateway-` does not.
 */
const REGION_USAGE_PREFIX = /^[A-Z]{2,5}\d*-/;

/**
 * Records of a CSV, streamed.
 *
 * Quote-aware, because the price description column carries commas and the disclaimer
 * carries newlines, and incremental, because the caller may be reading a file far too
 * large to hold. The mutable cursor is local to this generator and never escapes it.
 */
const csvRecords = async function* (stream: AsyncIterable<Uint8Array>): AsyncGenerator<readonly string[]> {
  const decoder = new TextDecoder('utf-8');
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let afterQuote = false;

  for await (const bytes of stream) {
    for (const character of decoder.decode(bytes, { stream: true })) {
      if (inQuotes) {
        if (character === '"') {
          inQuotes = false;
          afterQuote = true;
        } else field += character;
        continue;
      }
      if (afterQuote && character === '"') {
        // A doubled quote inside a quoted field is one literal quote.
        field += '"';
        inQuotes = true;
        afterQuote = false;
        continue;
      }
      afterQuote = false;
      if (character === '"') inQuotes = true;
      else if (character === ',') {
        row.push(field);
        field = '';
      } else if (character === '\n') {
        row.push(field);
        yield row;
        row = [];
        field = '';
      } else if (character !== '\r') field += character;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    yield row;
  }
};

const fail = (message: string, cause?: unknown): never => {
  throw new CloudmapError(E_PRICE_SYNC_AWS, message, cause === undefined ? undefined : { cause });
};

/** Rejects any URL addressing a service-level offer file rather than a region file. */
const guarded = (url: string): string => {
  if (/\/current\/index\.(?:json|csv)$/.test(url)) {
    throw new CloudmapError(
      E_PRICE_SYNC_FULL_OFFER,
      `refusing to request the full AWS offer file ${url}: it is ${AWS_FULL_OFFER_BYTES} bytes for AmazonEC2. Read current/<region>/index.csv instead.`,
    );
  }
  return url;
};

const conditional = (etag: string | undefined): { readonly headers: Readonly<Record<string, string>> } | undefined =>
  etag === undefined ? undefined : { headers: { 'if-none-match': etag } };

/** Header name to column index, case-insensitively: AWS has changed casing before. */
const columnIndex = (header: readonly string[]): ReadonlyMap<string, number> =>
  new Map(header.map((name, index) => [name.trim().toLowerCase(), index] as const));

interface CsvContext {
  readonly service: string;
  readonly region: string;
  readonly asOf: string;
}

/** One CSV row to an entry, or `undefined` when the filter drops it. */
const toEntry = (row: readonly string[], columns: ReadonlyMap<string, number>, context: CsvContext): PriceEntry | undefined => {
  const cell = (name: string): string => {
    const index = columns.get(name.toLowerCase());
    return index === undefined ? '' : (row[index] ?? '').trim();
  };

  // Reserved terms and savings plans price a commitment cloudmap cannot see.
  if (cell('TermType') !== 'OnDemand') return undefined;

  const productFamily = cell('Product Family');
  if (productFamily === '') return undefined;
  if (productFamily === COMPUTE_INSTANCE && COMPUTE_INSTANCE_FILTER.some(([column, wanted]) => cell(column) !== wanted)) return undefined;

  const rowRegion = cell('Region Code');
  if (rowRegion !== '' && rowRegion !== context.region) {
    fail(`${context.service}: a row of the ${context.region} file is for ${rowRegion}`);
  }
  const currency = cell('Currency');
  if (currency !== 'USD') fail(`${context.service}: expected USD in the bulk offer file, found "${currency}"`);

  const unit = cell('Unit');
  if (unit === '') fail(`${context.service}: a kept row has no Unit`);

  const amount = Number(cell('PricePerUnit'));
  if (!Number.isFinite(amount) || amount < 0) fail(`${context.service}: "${cell('PricePerUnit')}" is not a price`);

  const attributes = Object.fromEntries(
    Object.entries(ATTRIBUTE_COLUMNS).flatMap(([attribute, column]) => {
      const value = cell(column);
      if (value === '') return [];
      return [[attribute, attribute === 'usagetype' ? value.replace(REGION_USAGE_PREFIX, '') : value] as const];
    }),
  );

  // A service file can carry a sibling's rows; the row's own code wins when present.
  const service = cell('serviceCode');
  return {
    vendor: 'aws',
    service: service === '' ? context.service : service,
    productFamily,
    region: context.region,
    unit,
    purchaseOption: PURCHASE_OPTION,
    amount,
    attributes,
    confidence: 'live',
    asOf: context.asOf,
  };
};

/** Streams one region CSV, returning its kept rows or throwing without returning any. */
const readRegionCsv = async (stream: AsyncIterable<Uint8Array>, context: CsvContext): Promise<readonly PriceEntry[]> => {
  const entries: PriceEntry[] = [];
  let columns: ReadonlyMap<string, number> | undefined;

  for await (const row of csvRecords(stream)) {
    if (columns === undefined) {
      // The file opens with five metadata pairs; the header is the row starting SKU.
      if ((row[0] ?? '').trim().toLowerCase() !== 'sku') continue;
      columns = columnIndex(row);
      const missing = REQUIRED_COLUMNS.filter((name) => !columns?.has(name.toLowerCase()));
      if (missing.length > 0) fail(`${context.service}: the ${context.region} CSV has no ${missing.join(', ')} column`);
      continue;
    }
    if (row.length < 2) continue;
    const entry = toEntry(row, columns, context);
    if (entry !== undefined) entries.push(entry);
  }

  if (columns === undefined) fail(`${context.service}: the ${context.region} CSV has no header row`);
  return entries;
};

/**
 * Syncs the named services for one region from the AWS bulk Price List.
 *
 * @throws CloudmapError `E_PRICE_SYNC_AWS` when a file fails its shape check, and
 *   `E_PRICE_SYNC_FULL_OFFER` if anything addresses the multi-gigabyte offer file.
 */
export const loadAwsBulkPrices = async (options: AwsBulkOptions): Promise<AwsBulkResult> => {
  const origin = options.origin ?? AWS_BULK_ORIGIN;
  const previous = options.state?.etags ?? {};
  const etags: Record<string, AwsServiceEtags> = {};
  const prices: PriceEntry[] = [];
  const fresh: string[] = [];
  const unchanged: string[] = [];
  const absent: string[] = [];

  for (const service of options.services) {
    const known = previous[service];
    const indexUrl = guarded(`${origin}/offers/v1.0/aws/${service}/current/region_index.json`);
    const indexResponse = await options.client.get(indexUrl, conditional(known?.index));

    if (indexResponse.status === NOT_MODIFIED) {
      // This service has not been republished; its rows from the last run still stand.
      unchanged.push(service);
      if (known !== undefined) etags[service] = known;
      continue;
    }
    if (indexResponse.status !== 200) fail(`${service}: region index answered HTTP ${indexResponse.status}`);

    const parsed = RegionIndexSchema.safeParse(await indexResponse.json());
    if (!parsed.success) fail(`${service}: region index is not valid: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
    const index = parsed.success ? parsed.data : undefined;
    const region = index?.regions[options.region];
    const indexEtag = headerOf(indexResponse, 'etag') ?? known?.index;

    if (region === undefined) {
      absent.push(service);
      etags[service] = indexEtag === undefined ? {} : { index: indexEtag };
      continue;
    }

    // The region entry points at that region's JSON; the CSV is its sibling.
    const csvUrl = guarded(new URL(region.currentVersionUrl.replace(/index\.json$/, 'index.csv'), origin).toString());
    const csvResponse = await options.client.get(csvUrl, conditional(known?.csv));

    if (csvResponse.status === NOT_MODIFIED) {
      unchanged.push(service);
      etags[service] = known === undefined ? {} : { ...known, ...(indexEtag === undefined ? {} : { index: indexEtag }) };
      continue;
    }
    if (csvResponse.status !== 200) fail(`${service}: ${options.region} CSV answered HTTP ${csvResponse.status}`);

    const entries = await readRegionCsv(csvResponse.stream(), {
      service,
      region: options.region,
      // Every row is dated by ITS service file, never by the run: services move apart.
      asOf: index?.publicationDate ?? options.asOf,
    });

    prices.push(...entries);
    fresh.push(service);
    const csvEtag = headerOf(csvResponse, 'etag');
    etags[service] = {
      ...(indexEtag === undefined ? {} : { index: indexEtag }),
      ...(csvEtag === undefined ? {} : { csv: csvEtag }),
    };
  }

  return {
    catalogue: {
      $comment: `AWS bulk Price List, ${options.region}, services: ${fresh.join(', ') || 'none re-read'}.`,
      version: 1,
      currency: 'USD',
      asOf: options.asOf,
      confidence: 'live',
      prices,
    },
    state: { etags },
    fresh,
    unchanged,
    absent,
  };
};
