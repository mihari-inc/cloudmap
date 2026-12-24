// SPDX-License-Identifier: MIT

/**
 * `cloudmap price <snapshot>` and `cloudmap price sync <snapshot>` — the estimated
 * LIST PRICE of an estate, and the JSON cache it is computed from.
 *
 * This command does not estimate a bill and never claims to. A bill depends on usage
 * no inventory can see — the gigabytes that left a NAT gateway, the requests an ALB
 * served — so what it prints is the list price of the components that ARE knowable,
 * with every unknowable component shown as "depends on usage" beside the editable
 * default it would use, and every component it could not price counted out loud.
 * The assumptions behind the figures are part of the document, not a footnote.
 *
 * `price` reads a JSON cache and NOTHING else: no request leaves the machine, so the
 * command is deterministic, works offline and cannot be slowed down by a vendor.
 * `price sync` is the one place that can reach AWS, and only for the products this
 * estate actually uses, through the optional `@aws-sdk/client-pricing`. The cache is
 * a plain JSON file on purpose: a SQLite cache would put a native build in the
 * install path of every consumer of this CLI, for a file of a few hundred rows.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Resource } from '@mihari/cloudmap';
import {
  ASSUMPTIONS,
  awsPricingApiSource,
  catalogueSource,
  estimate,
  parsePriceCatalogue,
  priceKey,
  priceQueries,
  rollUp,
} from '@mihari/cloudmap/pricing';
import type { Currency, Estimate, PriceCatalogue, PriceEntry, PriceQuery, PriceSource } from '@mihari/cloudmap/pricing';

import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import { readJsonFile, writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { registerSecret } from '../secrets.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

/** The subcommand is not one this build has. */
export const E_PRICE_SUBCOMMAND = 'E_PRICE_SUBCOMMAND';
/** A required argument was not given. */
export const E_PRICE_ARGUMENT = 'E_PRICE_ARGUMENT';
/** `--format` or `--currency` is not one of the documented values. */
export const E_PRICE_OPTION = 'E_PRICE_OPTION';
/** The cache file is missing, and no estimate can be produced without one. */
export const E_PRICE_CACHE_MISSING = 'E_PRICE_CACHE_MISSING';
/** A sync would mix currencies inside one cache file. */
export const E_PRICE_CACHE_CURRENCY = 'E_PRICE_CACHE_CURRENCY';

/** Verbs of this command. The bare form estimates; `sync` refreshes the cache. */
export const PRICE_SUBCOMMANDS: readonly string[] = Object.freeze(['sync']);

/** Documented output formats. */
export const PRICE_FORMATS: readonly string[] = Object.freeze(['text', 'json']);

/** Documented currencies. */
export const PRICE_CURRENCIES: readonly string[] = Object.freeze(['EUR', 'USD']);

/** Where the cache lives when `--cache` is not given. */
export const DEFAULT_CACHE = 'cloudmap-prices.json';

/**
 * The AWS Price List bulk offers are published in USD only. Writing USD rows into a
 * EUR cache would produce a total that silently mixes two currencies, so a sync into
 * a non-USD cache is refused rather than converted at an undated rate.
 */
export const SYNC_CURRENCY: Currency = 'USD';

/** The title of every rendering. Never "Cost": this is not what the estate is billed. */
export const TITLE = 'Estimated list price';

const meta = { name: 'price', description: 'Estimate the list price of a snapshot from a local price cache' };

const args = {
  subcommand: { type: 'positional', required: false, description: `"sync" to refresh the cache, or the snapshot to price`, valueHint: 'sync|graph.json' },
  file: { type: 'positional', required: false, description: 'Snapshot to sync the cache for', valueHint: 'graph.json' },
  cache: { type: 'string', description: `JSON price cache to read (default ${DEFAULT_CACHE})` },
  currency: { type: 'string', description: `Currency of the estimate (${PRICE_CURRENCIES.join('|')}); the cache decides by default` },
  format: { type: 'string', description: `Output format (${PRICE_FORMATS.join('|')})`, default: 'text' },
  usage: { type: 'string', description: 'JSON file of typed quantities, by component id, promoting usage components' },
  'api-region': { type: 'string', description: 'Region the AWS Price List API itself is called in (sync)' },
  out: { type: 'string', alias: 'o', description: 'Write the document here instead of stdout' },
} satisfies ArgsDef;

const optionOf = (value: string | undefined, allowed: readonly string[], flag: string, fallback: string): string => {
  const chosen = value ?? fallback;
  if (!allowed.includes(chosen)) throw new CliError(E_PRICE_OPTION, `unknown ${flag} "${chosen}"; use ${allowed.join(', ')}`);
  return chosen;
};

/** Reads the cache, with an error that says how to create one rather than an ENOENT. */
const readCache = async (path: string): Promise<PriceCatalogue> => {
  try {
    return parsePriceCatalogue(await readJsonFile(path));
  } catch (cause) {
    if ((cause as { code?: string }).code !== 'ENOENT') throw cause;
    throw new CliError(E_PRICE_CACHE_MISSING, `no price cache at ${path}: run "cloudmap price sync <snapshot>" first, or pass --cache`, EXIT_VALIDATION);
  }
};

/** Typed quantities by component id: the operator's own assumptions, as a file. */
const readUsage = async (path: string | undefined): Promise<Readonly<Record<string, number>>> => {
  if (path === undefined) return {};
  const document = await readJsonFile(path);
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new CliError(E_PRICE_ARGUMENT, `${path} is not a usage file: expected a JSON object of component id to quantity`, EXIT_VALIDATION);
  }
  const entries = Object.entries(document as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new CliError(E_PRICE_ARGUMENT, `${path}: ${key} must be a non-negative number`, EXIT_VALIDATION);
    }
  }
  return Object.fromEntries(entries as [string, number][]);
};

const money = (value: number | null, currency: Currency): string => (value === null ? '' : `${currency === 'EUR' ? '€' : '$'}${value.toFixed(2)}`);

/** What the document says about itself: how much of the estate it covers, and from which cache. */
export interface RenderContext {
  readonly modelled: number;
  /** Resources in the snapshot, modelled or not. Never named `total`: that word belongs to the money. */
  readonly resources: number;
  readonly cache: string;
  readonly asOf: string;
}

/** One resource's breakdown, one component per line, the assumptions printed once. */
const renderEstimate = (one: Estimate, name: string): readonly string[] => {
  const header = `${name} (${one.kind}, ${one.region})`.padEnd(52);
  const lines = [`${header}${one.label}`];
  for (const component of one.components) {
    const quantity = component.quantity === null ? '—' : `${String(component.quantity)} ${component.unit}`;
    const rate = component.unitPrice === null ? 'no price row' : `${money(component.unitPrice, one.currency)}/${component.unit}`;
    const tag = component.confidence === null ? 'unpriced' : component.confidence === 'usage' ? 'usage, editable default' : component.confidence;
    lines.push(`  ${component.name.padEnd(38)}${`${quantity} x ${rate}`.padEnd(30)}${component.display.padEnd(22)}[${tag}]`);
  }
  return lines;
};

/** The whole document, assumptions included — a figure without them is a figure that will be misquoted. */
export const renderText = (estimates: readonly Estimate[], currency: Currency, context: RenderContext): string => {
  const total = rollUp(estimates, { currency });
  const lines: string[] = [`${TITLE} — ${String(context.modelled)} of ${String(context.resources)} resources have a cost model in this build`, ''];
  for (const one of estimates) lines.push(...renderEstimate(one, one.resourceId), '');
  lines.push(`${'Total'.padEnd(52)}${total.label}`);
  if (total.usageDependentCount > 0) lines.push(`  ${String(total.usageDependentCount)} components depend on usage and are NOT in this total`);
  if (total.unpricedCount > 0) lines.push(`  ${String(total.unpricedCount)} components could not be priced`);
  if (context.resources > context.modelled) lines.push(`  ${String(context.resources - context.modelled)} resources have no cost model in this build`);
  lines.push('', `Assumptions: ${ASSUMPTIONS.join('; ')}.`);
  lines.push(`Prices: ${context.cache}, published ${context.asOf}. A list price is not a bill: usage, discounts and tax are not in it.`);
  return `${lines.join('\n')}\n`;
};

/** Resources of a snapshot, in snapshot order, paired with the model that prices them. */
const estimateAll = async (resources: readonly Resource[], source: PriceSource, currency: Currency, usage: Readonly<Record<string, number>>): Promise<readonly Estimate[]> =>
  (await Promise.all(resources.map(async (resource) => await estimate({ resource, source, currency, usage })))).filter((one) => one.hasModel);

const runEstimate = async (parsed: ReturnType<typeof parseArgs<typeof args>>, io: CliIo): Promise<number> => {
  const file = parsed.subcommand;
  if (file === undefined || file === '') throw new CliError(E_PRICE_ARGUMENT, 'pass the snapshot to price, or "sync" to refresh the cache');
  const format = optionOf(parsed.format, PRICE_FORMATS, '--format', 'text');
  const cachePath = parsed.cache ?? DEFAULT_CACHE;
  const catalogue = await readCache(cachePath);
  const currency = optionOf(parsed.currency, PRICE_CURRENCIES, '--currency', catalogue.currency) as Currency;
  const snapshot = validateSnapshot(await readJsonFile(file));
  const usage = await readUsage(parsed.usage);

  const source = catalogueSource(catalogue, { id: cachePath });
  const estimates = await estimateAll(snapshot.resources, source, currency, usage);
  const context: RenderContext = { modelled: estimates.length, resources: snapshot.resources.length, cache: cachePath, asOf: catalogue.asOf };

  const document =
    format === 'json'
      ? `${JSON.stringify({ title: TITLE, currency, assumptions: ASSUMPTIONS, estimates, total: rollUp(estimates, { currency }), ...context }, null, 2)}\n`
      : renderText(estimates, currency, context);
  await writeText(parsed.out, document, io);
  note(io, `${TITLE.toLowerCase()} from ${cachePath} (published ${catalogue.asOf}); no request was made.`);
  return EXIT_OK;
};

/** The queries an estate puts to a catalogue, deduplicated, in first-seen order. */
export const missingQueries = (resources: readonly Resource[], catalogue: PriceCatalogue | undefined): readonly PriceQuery[] => {
  const known = new Set(
    (catalogue?.prices ?? []).map((entry: PriceEntry) =>
      priceKey({ vendor: entry.vendor, service: entry.service, productFamily: entry.productFamily, region: entry.region, unit: entry.unit, purchaseOption: entry.purchaseOption, attributes: entry.attributes }),
    ),
  );
  const seen = new Set<string>();
  const missing: PriceQuery[] = [];
  for (const resource of resources) {
    for (const query of priceQueries(resource)) {
      const key = priceKey(query);
      if (known.has(key) || seen.has(key)) continue;
      seen.add(key);
      missing.push(query);
    }
  }
  return missing;
};

/**
 * Registers the AWS credentials the SDK will pick up from the environment.
 *
 * Nothing here reads them for its own use; they are registered so that no error
 * message, from this process or reflected by a server, can print one on its way out.
 */
const guardCredentials = (): void => {
  for (const name of ['AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) registerSecret(process.env[name] ?? '');
};

const runSync = async (parsed: ReturnType<typeof parseArgs<typeof args>>, io: CliIo): Promise<number> => {
  const file = parsed.file;
  if (file === undefined || file === '') throw new CliError(E_PRICE_ARGUMENT, 'pass the snapshot whose products the cache must cover: cloudmap price sync graph.json');
  const cachePath = parsed.cache ?? DEFAULT_CACHE;
  let catalogue: PriceCatalogue | undefined;
  try {
    catalogue = parsePriceCatalogue(await readJsonFile(cachePath));
  } catch (cause) {
    if ((cause as { code?: string }).code !== 'ENOENT') throw cause;
    catalogue = undefined;
  }

  const snapshot = validateSnapshot(await readJsonFile(file));
  const missing = missingQueries(snapshot.resources, catalogue);
  if (missing.length === 0) {
    note(io, `${cachePath} already covers every product in ${file}; nothing fetched.`);
    return EXIT_OK;
  }
  if (catalogue !== undefined && catalogue.currency !== SYNC_CURRENCY) {
    throw new CliError(
      E_PRICE_CACHE_CURRENCY,
      `${cachePath} is a ${catalogue.currency} cache and the AWS Price List publishes ${SYNC_CURRENCY} only; sync into a ${SYNC_CURRENCY} cache instead of converting at an undated rate`,
    );
  }

  guardCredentials();
  const asOf = new Date().toISOString();
  const source = awsPricingApiSource({ ...(parsed['api-region'] === undefined ? {} : { apiRegion: parsed['api-region'] }), asOf });
  note(io, `fetching ${String(missing.length)} products from the AWS Price List API…`);
  const fetched: PriceEntry[] = [];
  for (const query of missing) {
    const quote = await source.getPrice(query);
    if (quote === undefined) continue;
    fetched.push({ vendor: query.vendor, service: query.service, productFamily: query.productFamily, region: query.region, unit: query.unit, purchaseOption: query.purchaseOption, attributes: query.attributes, amount: quote.amount, confidence: 'live', asOf: quote.asOf });
  }

  const merged: PriceCatalogue = {
    ...(catalogue ?? { version: 1 as const, currency: SYNC_CURRENCY, confidence: 'static' as const, prices: [] }),
    asOf,
    prices: [...(catalogue?.prices ?? []), ...fetched],
  };
  await writeText(cachePath, `${JSON.stringify(merged, null, 2)}\n`, io);
  note(io, `${cachePath}: ${String(fetched.length)} of ${String(missing.length)} products priced; ${String(missing.length - fetched.length)} had no on-demand row.`);
  return EXIT_OK;
};

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  return parsed.subcommand === 'sync' ? await runSync(parsed, io) : await runEstimate(parsed, io);
};

/** The `price` command. */
export const command: CliCommand = { meta, args, execute };
