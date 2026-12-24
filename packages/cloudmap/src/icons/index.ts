// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/icons` — Tier-1 icon chain (vendor -> category glyph -> plain
 * tile), sprite builders and attribution list. Vendor artwork is never bundled:
 * hosts register it at runtime through {@link registerVendorIcons}.
 */
export {
  ICON_REF_PATTERN,
  IconsError,
  VIEW_BOX_PATTERN,
  assertValidSymbol,
  isIconRef,
  isSafeBody,
  parseIconRef,
  symbolIdOf,
} from './symbol.js';
export type { IconRef, IconSymbol, IconTier, ParsedIconRef } from './symbol.js';

export { CARBON_IDS, K8S_COMMUNITY_COMMIT, K8S_COMMUNITY_REPO, K8S_ICONS, LUCIDE_SLUGS } from './picks.js';
export type { K8sIconPick } from './picks.js';

export { TIER1_GENERATED, TIER1_GENERATOR } from './tier1.generated.js';
export { CLOUDMAP_SOURCE, PLAIN_TILE, PLAIN_TILE_REF, TIER1_SYMBOLS, hasTier1Symbol, tier1Symbol } from './tier1.js';

export { CATEGORY_GLYPH, KIND_GLYPH, glyphForCategory, glyphForKind } from './categories.js';

export { createIconProvider, defaultIconProvider, registerVendorIcons, resolveIcon } from './provider.js';
export type { IconProvider, IconProviderOptions, IconResolution, IconSubject, ResolvedIcon, VendorIconSet } from './provider.js';
export { loadIconProvider } from './lazy.js';

export { buildSprite, buildSymbol, buildSymbolDefs, selectSymbols } from './sprite.js';
export type { SpriteOptions } from './sprite.js';

export { PROJECTABLE_ICON_SETS, isoIconMatrix, isoIconPlacement } from './iso/policy.js';
export type { IsoIconPlacement } from './iso/policy.js';
export { ISO_TILE_REFS, ISO_TILE_SYMBOLS, buildIsoSymbolDefs, isoTileRef, isoTileSymbol } from './iso/tiles.js';

export { ICON_ATTRIBUTIONS, iconAttributions } from './attribution.js';
export type { IconAttribution } from './attribution.js';
