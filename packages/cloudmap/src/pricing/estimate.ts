// SPDX-License-Identifier: MIT

/**
 * The estimator: a BREAKDOWN, never a single number.
 *
 * `estimate()` takes one resource, a {@link PriceSource} and a currency, and returns
 * every component the cost model declares, each with its own quantity, unit, unit
 * price, confidence and — when it cannot be known — the sentence "depends on usage"
 * plus the editable default it would use if the operator typed one. It also returns
 * the assumptions the figures rest on, because a figure whose assumptions are not on
 * screen next to it is a figure that will be quoted back at you.
 *
 * What it will NOT do, on purpose:
 *   - fold a usage-dependent component into the total (it contributes nothing and is
 *     counted instead, so a roll-up can say "plus 5 components that depend on usage");
 *   - drop a component it could not price (it is counted as unpriced, first-class);
 *   - report a bill. This is list price for the knowable parts, and every label says
 *     so with the "(list)" suffix.
 */
import { CloudmapError } from '../errors.js';

import { USAGE_DEPENDS_TEXT, contributesToTotal, weakest } from './confidence.js';
import type { Confidence } from './confidence.js';
import { HOURS_PER_MONTH, costModelFor } from './models.js';
import type { AttributeSpec, CostComponentModel, CostModel, QuantitySpec } from './models.js';
import { PURCHASE_OPTION } from './price-source.js';
import type { Currency, PriceQuery, PriceQuote, PriceSource, PriceVendor } from './price-source.js';

/** Two estimates in different currencies were added together. */
export const E_PRICING_CURRENCY = 'E_PRICING_CURRENCY';

/**
 * The assumptions behind EVERY figure this module produces. They travel with the
 * breakdown rather than living in a tooltip, and the app renders them beside the
 * number, never behind a hover.
 */
export const ASSUMPTIONS: readonly string[] = Object.freeze([
  '730 hours per month',
  'on-demand purchase option',
  'Linux operating system',
  'list price, before any negotiated rate',
  'no committed-use or savings-plan discount',
  'no tax',
]);

/** What a component renders when nothing in the catalogue priced it. */
export const NOT_PRICED_TEXT = 'not priced';

/** Currency symbols. Deliberately not `Intl`: the output must not vary by locale. */
const SYMBOLS: Readonly<Record<Currency, string>> = Object.freeze({ EUR: '€', USD: '$' });

/**
 * A monthly figure, always marked as a list price.
 *
 * @param amount - the monthly total of the knowable components.
 * @param currency - the currency of that total.
 */
export const formatMonthly = (amount: number, currency: Currency): string =>
  `≈ ${SYMBOLS[currency]}${amount.toFixed(2)}/mo (list)`;

/** The slice of a `Resource` the estimator reads. A full `Resource` satisfies it. */
export interface PricedResource {
  readonly id: string;
  readonly provider: string;
  readonly kind: string;
  readonly scope: { readonly region?: string | undefined };
  readonly cost?: { readonly hints?: Readonly<Record<string, string | number>> | undefined } | undefined;
}

/** The editable starting point offered for a quantity nobody can observe. */
export interface UsageDefault {
  readonly quantity: number;
  readonly unit: string;
  readonly editable: true;
}

/** One priced (or deliberately unpriced) line of a breakdown. */
export interface ComponentBreakdown {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  /** `null` only when neither a hint nor a default produced one. */
  readonly quantity: number | null;
  /** The list rate, which is a fact even for a usage-dependent component. */
  readonly unitPrice: number | null;
  /** `null` whenever a number would be a guess: usage-dependent, or unpriced. */
  readonly monthly: number | null;
  /** `null` only when the component could not be priced at all. */
  readonly confidence: Confidence | null;
  /** What a UI prints for this line, so two surfaces cannot word it differently. */
  readonly display: string;
  readonly usageDefault?: UsageDefault;
  readonly note?: string;
  readonly priceSource?: string;
  readonly asOf?: string;
}

/** The breakdown of one resource. */
export interface Estimate {
  readonly resourceId: string;
  readonly provider: string;
  readonly kind: string;
  readonly region: string;
  readonly currency: Currency;
  readonly components: readonly ComponentBreakdown[];
  /** Sum of the components that could honestly be priced. Never includes `usage`. */
  readonly knownMonthly: number;
  readonly usageDependentCount: number;
  readonly unpricedCount: number;
  /** `false` when this build ships no cost model for the kind. */
  readonly hasModel: boolean;
  readonly confidence: Confidence;
  readonly assumptions: readonly string[];
  readonly label: string;
}

/** What `estimate()` needs. */
export interface EstimateInput {
  readonly resource: PricedResource;
  readonly source: PriceSource;
  readonly currency: Currency;
  /**
   * Quantities the operator typed, by component id. A typed quantity promotes a
   * usage-dependent component to a priced one — the blueprint budget mode — but
   * never above `static`: the price may be live, the quantity is still asserted.
   */
  readonly usage?: Readonly<Record<string, number>> | undefined;
}

/** The region a resource is priced in; a global resource still needs one. */
const regionOf = (resource: PricedResource): string => resource.scope.region ?? 'global';

const hintValue = (resource: PricedResource, hint: string): string | number | undefined => resource.cost?.hints?.[hint];

/** A quantity, and whether it is one nobody can observe. */
interface ResolvedQuantity {
  readonly value: number | null;
  readonly usageDependent: boolean;
}

const resolveQuantity = (spec: QuantitySpec, resource: PricedResource): ResolvedQuantity => {
  switch (spec.kind) {
    case 'hours':
      return { value: HOURS_PER_MONTH, usageDependent: false };
    case 'constant':
      return { value: spec.value, usageDependent: false };
    case 'hint': {
      const raw = hintValue(resource, spec.hint);
      const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
      if (Number.isFinite(numeric)) return { value: numeric, usageDependent: false };
      // The hint a normalizer would have filled is absent: fall back to an editable
      // default rather than inventing a size the inventory never reported.
      return { value: spec.usageDefault ?? null, usageDependent: spec.usageDefault !== undefined };
    }
    case 'usage':
      return { value: spec.default, usageDependent: true };
  }
};

/** Resolves the lookup attributes, or `undefined` when a required hint is missing. */
const resolveAttributes = (
  specs: Readonly<Record<string, AttributeSpec>>,
  resource: PricedResource,
): Record<string, string> | undefined => {
  const resolved: Record<string, string> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (typeof spec === 'string') {
      resolved[key] = spec;
      continue;
    }
    const raw = hintValue(resource, spec.hint);
    if (raw === undefined) {
      // No hint at all: the model may name an assumed default, or the component goes
      // unpriced. It never falls back to "whatever the first catalogue row says".
      if (spec.default === undefined) return undefined;
      resolved[key] = spec.default;
      continue;
    }
    const mapped = spec.map === undefined ? String(raw) : spec.map[String(raw)];
    // A hinted value the model has no translation for is a value we cannot price.
    if (mapped === undefined) return undefined;
    resolved[key] = mapped;
  }
  return resolved;
};

/**
 * The catalogue question one component asks, or `undefined` when it asks none —
 * a free component, or one whose lookup needs a hint this resource does not carry.
 */
const queryFor = (component: CostComponentModel, model: CostModel, resource: PricedResource): PriceQuery | undefined => {
  if (component.price.kind === 'free') return undefined;
  const attributes = resolveAttributes(component.price.attributes, resource);
  if (attributes === undefined) return undefined;
  return {
    vendor: model.vendor as PriceVendor,
    service: component.price.service,
    productFamily: component.price.productFamily,
    region: regionOf(resource),
    unit: component.price.unit,
    purchaseOption: PURCHASE_OPTION,
    attributes,
  };
};

/**
 * Every question this resource would put to a price source.
 *
 * `cloudmap price sync` walks a snapshot through this to learn exactly which rows
 * its cache needs, so a sync fetches the estate's products and nothing else.
 *
 * @param resource - the resource to enumerate the lookups of.
 * @returns the queries, empty when this build has no model for the kind.
 */
export const priceQueries = (resource: PricedResource): readonly PriceQuery[] => {
  const model = costModelFor(resource);
  if (model === undefined) return [];
  return model.components.flatMap((component) => {
    const query = queryFor(component, model, resource);
    return query === undefined ? [] : [query];
  });
};

const quoteFor = async (
  component: CostComponentModel,
  model: CostModel,
  resource: PricedResource,
  source: PriceSource,
): Promise<PriceQuote | undefined> => {
  const query = queryFor(component, model, resource);
  return query === undefined ? undefined : await source.getPrice(query);
};

/** A quote in a currency the caller did not ask for is a refusal, not a conversion. */
const assertCurrency = (quote: PriceQuote, currency: Currency, componentId: string): void => {
  if (quote.currency === currency) return;
  throw new CloudmapError(
    E_PRICING_CURRENCY,
    `component ${componentId} is priced in ${quote.currency} but the estimate is in ${currency}; supply a catalogue in ${currency} rather than converting silently`,
  );
};

const priceComponent = async (
  component: CostComponentModel,
  model: CostModel,
  input: EstimateInput,
): Promise<ComponentBreakdown> => {
  const base = { id: component.id, name: component.name, unit: component.unit, ...(component.note === undefined ? {} : { note: component.note }) };
  const override = input.usage?.[component.id];
  const resolved = resolveQuantity(component.quantity, input.resource);
  const quantity = override ?? resolved.value;
  // A typed quantity turns an unknowable line into an assumed one: still an
  // assumption, so it is never reported as better than `static`.
  const usageDependent = resolved.usageDependent && override === undefined;

  if (component.price.kind === 'free') {
    return { ...base, quantity, unitPrice: 0, monthly: 0, confidence: 'free', display: 'free' };
  }

  const quote = await quoteFor(component, model, input.resource, input.source);
  if (quote !== undefined) assertCurrency(quote, input.currency, component.id);
  const unitPrice = quote?.amount ?? null;
  const provenance = quote === undefined ? {} : { priceSource: quote.sourceId, asOf: quote.asOf };

  if (usageDependent) {
    // The rate is a fact and may be shown. The monthly figure would be a guess, so
    // there is no monthly figure — only the default the operator can edit.
    return {
      ...base,
      ...provenance,
      quantity,
      unitPrice,
      monthly: null,
      confidence: 'usage',
      display: USAGE_DEPENDS_TEXT,
      ...(quantity === null ? {} : { usageDefault: { quantity, unit: component.unit, editable: true } as UsageDefault }),
    };
  }

  if (quote === undefined || quantity === null) {
    return { ...base, ...provenance, quantity, unitPrice, monthly: null, confidence: null, display: NOT_PRICED_TEXT };
  }

  const monthly = quantity * quote.amount;
  const confidence: Confidence = override === undefined ? quote.confidence : 'static';
  return { ...base, ...provenance, quantity, unitPrice, monthly, confidence, display: formatMonthly(monthly, input.currency) };
};

/** The label of a total: a figure when something was priced, a sentence otherwise. */
const labelFor = (
  components: readonly ComponentBreakdown[],
  knownMonthly: number,
  currency: Currency,
  counts: { readonly usage: number; readonly unpriced: number },
): string => {
  const priced = components.some((component) => component.confidence !== null && contributesToTotal(component.confidence));
  if (priced) return formatMonthly(knownMonthly, currency);
  if (counts.unpriced > 0 || counts.usage === 0) return NOT_PRICED_TEXT;
  return USAGE_DEPENDS_TEXT;
};

/**
 * The breakdown of one resource.
 *
 * @param input - the resource, the price source, the target currency and any
 *   quantities the operator typed.
 * @returns every component with its own confidence, plus the assumptions used.
 * @throws CloudmapError `E_PRICING_CURRENCY` when the catalogue answers in another
 *   currency: converting behind the reader's back would hide an FX assumption.
 */
export const estimate = async (input: EstimateInput): Promise<Estimate> => {
  const model = costModelFor(input.resource);
  const components =
    model === undefined ? [] : await Promise.all(model.components.map(async (component) => await priceComponent(component, model, input)));

  const knownMonthly = components.reduce((total, component) => total + (component.monthly ?? 0), 0);
  const usageDependentCount = components.filter((component) => component.confidence === 'usage').length;
  const unpricedCount = components.filter((component) => component.confidence === null).length;
  const confidences = components.flatMap((component) => (component.confidence === null ? [] : [component.confidence]));

  return {
    resourceId: input.resource.id,
    provider: input.resource.provider,
    kind: input.resource.kind,
    region: regionOf(input.resource),
    currency: input.currency,
    components,
    knownMonthly,
    usageDependentCount,
    unpricedCount,
    hasModel: model !== undefined,
    confidence: weakest(confidences),
    assumptions: ASSUMPTIONS,
    label: labelFor(components, knownMonthly, input.currency, { usage: usageDependentCount, unpriced: unpricedCount }),
  };
};

/** The total over several resources, with its unknowns kept in plain sight. */
export interface RollUp {
  readonly currency: Currency;
  readonly resourceCount: number;
  readonly knownMonthly: number;
  readonly usageDependentCount: number;
  readonly unpricedCount: number;
  readonly confidence: Confidence;
  readonly assumptions: readonly string[];
  readonly label: string;
}

/**
 * Adds estimates up.
 *
 * The unpriced and usage-dependent counts are values of the result, not a footnote:
 * a total of €113/mo "plus 5 components that depend on usage" is the honest sentence,
 * and the caller cannot render the first half without the second.
 *
 * @throws CloudmapError `E_PRICING_CURRENCY` when the estimates disagree on currency.
 */
export const rollUp = (estimates: readonly Estimate[], options: { readonly currency: Currency }): RollUp => {
  for (const one of estimates) {
    if (one.currency !== options.currency) {
      throw new CloudmapError(
        E_PRICING_CURRENCY,
        `cannot add an estimate in ${one.currency} to a roll-up in ${options.currency}: currencies are never converted silently`,
      );
    }
  }
  const knownMonthly = estimates.reduce((total, one) => total + one.knownMonthly, 0);
  const usageDependentCount = estimates.reduce((total, one) => total + one.usageDependentCount, 0);
  const unpricedCount = estimates.reduce((total, one) => total + one.unpricedCount, 0);
  const priced = estimates.some((one) => one.components.some((c) => c.confidence !== null && contributesToTotal(c.confidence)));
  return {
    currency: options.currency,
    resourceCount: estimates.length,
    knownMonthly,
    usageDependentCount,
    unpricedCount,
    confidence: weakest(estimates.map((one) => one.confidence)),
    assumptions: ASSUMPTIONS,
    label: priced ? formatMonthly(knownMonthly, options.currency) : usageDependentCount > 0 ? USAGE_DEPENDS_TEXT : NOT_PRICED_TEXT,
  };
};
