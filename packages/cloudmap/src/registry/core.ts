// SPDX-License-Identifier: MIT

/**
 * Type registry mechanics and the EAGER half of the shipped tables.
 *
 * Split out of `./index.ts` for one reason: what a module *imports* is what a bundler
 * must ship. `../icons/provider.ts` needs a registry for its default argument, the SVG
 * writer needs `../icons/sprite.ts`, and the viewer needs the SVG writer — so whatever
 * this module imports lands in the browser closure of `./view` and `./render`, whether
 * a viewer ever resolves a type of that provider or not. The barrel (`./index.ts`) also
 * carries the IaC alias tables and every provider table; importing it from the icon
 * chain dragged all of them down the wire.
 *
 * So the eager tables live here, alone, and the browser closure gets exactly them.
 * Everything else — Azure, Google Cloud, the alias tables — is reached through
 * `./lazy.ts` (on demand, code-split) or through the barrel (Node-side entries, which
 * are not budgeted).
 *
 * Immutable: `createRegistry()` returns a frozen instance and `with()` a new one;
 * `resolve()` never throws and maps unregistered types to `kind: 'unknown'` with a
 * category fallback derived from the service or namespace.
 */
import { UNKNOWN_CATEGORY, UNKNOWN_KIND, categoryOf } from '../model/kinds.js';
import type { Category } from '../model/kinds.js';
import { typeKeyOf } from '../model/ids.js';
import type { ProviderId } from '../model/resource.js';
import { AWS_SERVICE_ALIASES, AWS_SERVICE_CATEGORIES } from './aws-kinds.js';
import { AWS_SYNTHETIC_TYPES, AWS_TYPES } from './aws-types.js';
import { K8S_TYPES } from './k8s-types.js';
import { AZURE_NAMESPACE_CATEGORIES, GCP_API_CATEGORIES } from './service-categories.js';
import type { ResolvedType, TypeEntry } from './types.js';

/** An immutable lookup over registry rows. */
export interface TypeRegistry {
  readonly entries: readonly TypeEntry[];
  /** Exact row for `(provider, type)`; the type is normalised first (Azure lower-cased, Kubernetes version stripped). */
  lookup(provider: ProviderId, type: string): TypeEntry | undefined;
  /** Never throws; unregistered types resolve to `kind: 'unknown'` with a category fallback. */
  resolve(provider: ProviderId, type: string): ResolvedType;
  /** A new registry with `more` rows appended (later rows win). */
  with(more: readonly TypeEntry[]): TypeRegistry;
}

/** Azure types are compared lower-cased, as Azure Resource Graph returns them. */
export const normaliseType = (provider: ProviderId, type: string): string => (provider === 'azure' ? type.toLowerCase() : type);

const CFN_PATTERN = /^AWS::([A-Za-z0-9]+)::[A-Za-z0-9]+$/;

/** `terraform:<type>` — the provider-less shape an unaliased IaC name keeps. */
export const TERRAFORM_PREFIX = 'terraform:';

const awsService = (type: string): string => {
  const namespace = CFN_PATTERN.exec(type)?.[1]?.toLowerCase();
  return namespace === undefined ? '' : (AWS_SERVICE_ALIASES[namespace] ?? namespace);
};

const azureNamespace = (type: string): string => type.split('/')[0] ?? '';
const gcpApi = (type: string): string => type.split('.googleapis.com/')[0] ?? '';
const k8sGroup = (typeKey: string): string => typeKey.split('/')[0] ?? '';
const terraformProvider = (type: string): string => type.slice(TERRAFORM_PREFIX.length).split('_')[0] ?? '';

/** Service short name of an unregistered type. */
const fallbackService = (provider: ProviderId, type: string, typeKey: string): string => {
  switch (provider) {
    case 'aws':
      return awsService(type);
    case 'azure':
      return azureNamespace(type).replace(/^microsoft\./, '');
    case 'gcp':
      return gcpApi(type);
    case 'kubernetes':
      return k8sGroup(typeKey);
    case 'terraform':
      return type.startsWith(TERRAFORM_PREFIX) ? terraformProvider(type) : '';
  }
};

/**
 * Category of an unregistered type from its service / namespace / API.
 *
 * THE NAMESPACE MAPS STAY EAGER, AND THAT IS THE POINT. A scene whose Azure table was
 * never loaded must degrade the way a genuinely unknown Azure type already degrades —
 * its own provider's category glyph, then the plain tile — and never borrow the icon of
 * a neighbouring provider. These maps are a few hundred bytes and they key on the
 * namespace alone (`microsoft.compute`), never on a full type, so they cost nothing and
 * match no provider-table marker.
 */
const fallbackCategory = (provider: ProviderId, type: string, service: string): Category => {
  switch (provider) {
    case 'aws':
      return AWS_SERVICE_CATEGORIES[service] ?? UNKNOWN_CATEGORY;
    case 'azure':
      return AZURE_NAMESPACE_CATEGORIES[azureNamespace(type)] ?? UNKNOWN_CATEGORY;
    case 'gcp':
      return GCP_API_CATEGORIES[gcpApi(type)] ?? UNKNOWN_CATEGORY;
    default:
      return UNKNOWN_CATEGORY;
  }
};

const entryKey = (provider: ProviderId, typeKey: string): string => `${provider} ${typeKey}`;

const fromEntry = (entry: TypeEntry, type: string, typeKey: string): ResolvedType =>
  Object.freeze({
    provider: entry.provider,
    type,
    typeKey,
    kind: entry.kind,
    category: entry.category,
    service: entry.service,
    known: true,
    ...(entry.icon === undefined ? {} : { icon: entry.icon }),
    ...(entry.global === undefined ? {} : { global: entry.global }),
  });

const unknownType = (provider: ProviderId, type: string, typeKey: string): ResolvedType => {
  const service = fallbackService(provider, type, typeKey);
  return Object.freeze({
    provider,
    type,
    typeKey,
    kind: UNKNOWN_KIND,
    category: fallbackCategory(provider, type, service),
    service,
    known: false,
  });
};

/** Builds an immutable registry; later rows override earlier ones for the same `(provider, type)`. */
export const createRegistry = (entries: readonly TypeEntry[]): TypeRegistry => {
  const frozen: readonly TypeEntry[] = Object.freeze(entries.map((e) => Object.freeze({ ...e })));
  const index: ReadonlyMap<string, TypeEntry> = new Map(
    frozen.map((e) => [entryKey(e.provider, normaliseType(e.provider, e.type)), e]),
  );
  const lookup = (provider: ProviderId, type: string): TypeEntry | undefined =>
    index.get(entryKey(provider, typeKeyOf(provider, normaliseType(provider, type))));
  const resolve = (provider: ProviderId, type: string): ResolvedType => {
    const normalised = normaliseType(provider, type);
    const typeKey = typeKeyOf(provider, normalised);
    const entry = index.get(entryKey(provider, typeKey));
    return entry === undefined ? unknownType(provider, normalised, typeKey) : fromEntry(entry, normalised, typeKey);
  };
  return Object.freeze({ entries: frozen, lookup, resolve, with: (more: readonly TypeEntry[]) => createRegistry([...frozen, ...more]) });
};

/**
 * Providers whose rows are in every bundle, browser included.
 *
 * AWS is 1760 rows / 28.5 kB gzip and is what nearly every map is made of, so it stays;
 * Kubernetes is 33 rows / 764 B, too small to be worth a round trip. Moving AWS out is
 * one edit — drop `'aws'` here and add a loader in `./lazy.ts` — and would be the single
 * largest win left, but it is a separate decision because it changes what an AWS map
 * costs on first paint.
 */
export const EAGER_PROVIDERS: readonly ProviderId[] = Object.freeze(['aws', 'kubernetes', 'terraform']);

/** The eagerly bundled rows: generated AWS rows, synthetic AWS types and the Kubernetes rows. */
export const EAGER_TYPES: readonly TypeEntry[] = Object.freeze([...AWS_TYPES, ...AWS_SYNTHETIC_TYPES, ...K8S_TYPES]);

/**
 * The registry every bundle carries: {@link EAGER_TYPES} only.
 *
 * A type of a lazily-split provider resolves here to `kind: 'unknown'` with its own
 * namespace's category — never throwing, never another provider's row. Callers that
 * need those rows ask `loadRegistry()` in `./lazy.ts` for them, which is what the async
 * `layout()` does for the providers a plan actually contains.
 */
export const defaultRegistry: TypeRegistry = createRegistry(EAGER_TYPES);

/** `defaultRegistry.resolve()`; never throws. */
export const resolveType = (provider: ProviderId, type: string): ResolvedType => defaultRegistry.resolve(provider, type);

/** Category helper re-exported for providers building rows by hand. */
export { categoryOf };
