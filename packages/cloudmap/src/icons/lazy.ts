// SPDX-License-Identifier: MIT

/**
 * The icon chain over on-demand provider tables.
 *
 * {@link defaultIconProvider} resolves against the eagerly bundled registry, which is
 * what keeps `./view` and `./render` inside their budget — and it means a subject of a
 * lazily-split provider degrades there to its category glyph or the plain tile. That is
 * the right answer for a sync path that only reads refs already on a scene, and the
 * wrong one for the async path that DECIDES those refs. `layout()` calls this first, for
 * the providers its plan actually contains, and the scene it produces carries exactly
 * the refs it carried before the split.
 *
 * Providers are cached per registry instance: `loadRegistry()` hands back the same frozen
 * registry for the same provider set, so a host laying out repeatedly builds the symbol
 * index once. Nothing is mutated — a cache miss builds a new frozen provider.
 */
import type { ProviderId } from '../model/resource.js';
import { loadRegistry } from '../registry/lazy.js';
import type { TypeRegistry } from '../registry/core.js';
import { createIconProvider, defaultIconProvider } from './provider.js';
import type { IconProvider, IconProviderOptions } from './provider.js';

/** One provider per registry, for the vendor-less chain the engine itself uses. */
const cache = new WeakMap<TypeRegistry, IconProvider>();

const cached = (registry: TypeRegistry): IconProvider => {
  const hit = cache.get(registry);
  if (hit !== undefined) return hit;
  const built = createIconProvider({ registry });
  cache.set(registry, built);
  return built;
};

/**
 * An icon provider that knows the types of `providers`, loading their tables if needed.
 *
 * Returns {@link defaultIconProvider} unchanged when nothing has to be loaded and no
 * vendor set is given, so an AWS-only estate resolves through the very same instance it
 * always did. `options.registry` wins outright: a host that brought its own registry has
 * already decided what is in it.
 */
export const loadIconProvider = async (providers: Iterable<ProviderId>, options: IconProviderOptions = {}): Promise<IconProvider> => {
  const registry = options.registry ?? (await loadRegistry(providers));
  const vendors = options.vendors ?? [];
  if (vendors.length === 0) return cached(registry);
  return createIconProvider({ vendors, registry });
};
