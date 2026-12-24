// SPDX-License-Identifier: MIT

/**
 * On-demand provider type tables.
 *
 * WHY A LOADER AND NOT A BIGGER BUNDLE. `./core.ts` concatenated every provider's
 * table into one eager `defaultRegistry`, and because `../icons/provider.ts` takes that
 * registry as a default argument, every module that touches an icon — the SVG writer,
 * therefore the viewer — pulled all of them. A browser opening an AWS map downloaded the
 * Azure and Google Cloud rows too: 5.5 kB gzip it never reads, inside a 120 kB budget.
 *
 * WHY IT WORKS. `layout()` is async and is where a scene's icon refs are decided
 * (`buildPlan` -> `resolveIcon`); `renderSvg` is sync and only reads refs that are
 * already on the scene. So the tables are needed in an async path and in no sync one:
 * `layout()` awaits exactly the providers its plan contains, and the render path never
 * asks. A host with its own sync pipeline can still have the rows eagerly, from the
 * `./registry/azure` and `./registry/gcp` subpaths, and inject its own registry.
 *
 * WHY A TABLE OF THUNKS RATHER THAN A COMPUTED SPECIFIER. `import('./' + name)` is a
 * glob to a bundler; a literal specifier per provider is a code-split point every
 * bundler understands, and the set of splittable providers stays a value this module
 * owns — adding one is a row, moving AWS out of `EAGER_PROVIDERS` is a row.
 *
 * Nothing here mutates a registry: the memo caches promises, and each composed registry
 * is a new frozen instance from `createRegistry`.
 */
import type { ProviderId } from '../model/resource.js';
import { EAGER_TYPES, createRegistry, defaultRegistry } from './core.js';
import type { TypeRegistry } from './core.js';
import type { TypeEntry } from './types.js';

/** Provider -> the module holding its rows. Literal specifiers: each one is a split point. */
const LOADERS: Readonly<Partial<Record<ProviderId, () => Promise<readonly TypeEntry[]>>>> = Object.freeze({
  azure: async () => (await import('./azure-types.js')).AZURE_TYPES,
  gcp: async () => (await import('./gcp-types.js')).GCP_TYPES,
});

/** The providers whose tables are fetched on demand rather than bundled. */
export const LAZY_PROVIDERS: readonly ProviderId[] = Object.freeze(Object.keys(LOADERS) as ProviderId[]);

/** Whether `provider`'s rows arrive through {@link loadProviderTypes} instead of the bundle. */
export const isLazyProvider = (provider: string): provider is ProviderId => (LAZY_PROVIDERS as readonly string[]).includes(provider);

/** In-flight and settled loads, keyed by provider: a table is fetched and parsed once per process. */
const tableCache = new Map<ProviderId, Promise<readonly TypeEntry[]>>();

/**
 * The rows of one provider, loading them the first time.
 *
 * An eagerly bundled provider returns nothing to add — it is already in
 * {@link defaultRegistry} — so callers can pass any provider without branching.
 */
export const loadProviderTypes = async (provider: ProviderId): Promise<readonly TypeEntry[]> => {
  const load = LOADERS[provider];
  if (load === undefined) return [];
  const pending = tableCache.get(provider) ?? load();
  tableCache.set(provider, pending);
  return pending;
};

/** Composed registries, keyed by the sorted lazy providers they carry. */
const registryCache = new Map<string, Promise<TypeRegistry>>();

/**
 * A registry covering the eager rows plus the tables of `providers`.
 *
 * Returns {@link defaultRegistry} itself when no lazy table is involved, so an AWS-only
 * or Kubernetes-only estate keeps the exact registry — and therefore the exact icon
 * provider — it had before the split. Repeated calls for the same provider set share one
 * instance, which is what lets `layout()` call this on every run.
 */
export const loadRegistry = async (providers: Iterable<ProviderId>): Promise<TypeRegistry> => {
  const wanted = [...new Set([...providers].filter(isLazyProvider))].sort();
  if (wanted.length === 0) return defaultRegistry;
  const key = wanted.join(' ');
  const cached = registryCache.get(key);
  if (cached !== undefined) return cached;
  const pending = Promise.all(wanted.map(loadProviderTypes)).then((tables) => createRegistry([...EAGER_TYPES, ...tables.flat()]));
  registryCache.set(key, pending);
  return pending;
};
