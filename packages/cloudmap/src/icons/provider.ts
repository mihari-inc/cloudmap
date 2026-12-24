// SPDX-License-Identifier: MIT

/**
 * IconProvider: the resolution chain vendor -> Tier-1 glyph (registry row, kind,
 * category) -> plain tile. `resolve()` never returns `undefined`. Providers are
 * frozen values; {@link registerVendorIcons} returns a new provider and never
 * mutates the input, so Tier-2 artwork stays a runtime, host-supplied concern.
 */
import { categoryOf, isKnownCategory, isKnownKind } from '../model/kinds.js';
import { PROVIDER_IDS } from '../model/resource.js';
import type { ProviderId } from '../model/resource.js';
import { defaultRegistry } from '../registry/core.js';
import type { TypeRegistry } from '../registry/core.js';
import { CATEGORY_GLYPH, glyphForKind } from './categories.js';
import type { IconRef, IconSymbol, IconTier } from './symbol.js';
import { IconsError, assertValidSymbol } from './symbol.js';
import { PLAIN_TILE, TIER1_SYMBOLS, tier1Symbol } from './tier1.js';

/** What the resolver looks at; every field optional so partial subjects resolve too. */
export interface IconSubject {
  readonly provider?: string | undefined;
  readonly type?: string | undefined;
  readonly kind?: string | undefined;
  readonly category?: string | undefined;
  /** An explicit ref (for example a scene node's `icon`) tried before everything else. */
  readonly icon?: string | undefined;
}

/** Which rule of the chain produced the icon. */
export type IconResolution = 'explicit' | 'vendor' | 'registry' | 'kind' | 'category' | 'tile';

/** A resolved icon: always carries a symbol. */
export interface ResolvedIcon {
  readonly ref: IconRef;
  readonly symbolId: string;
  readonly symbol: IconSymbol;
  readonly tier: IconTier;
  readonly via: IconResolution;
}

/**
 * A Tier-2 vendor icon set a host registers at runtime (artwork is never bundled).
 * `resolve()` returns the ref of one of `symbols` for a subject, or `undefined`.
 */
export interface VendorIconSet {
  /** Set name, also the ref prefix of its symbols (`aws` -> `aws:ec2`). */
  readonly name: string;
  /** SPDX identifier or `NOASSERTION` for proprietary artwork terms. */
  readonly license: string;
  readonly source: string;
  readonly symbols: readonly IconSymbol[];
  resolve(subject: IconSubject): IconRef | undefined;
}

/** The immutable resolution chain. */
export interface IconProvider {
  readonly vendors: readonly VendorIconSet[];
  /** Every symbol known to this provider (vendor sets first, then Tier-1). */
  readonly symbols: readonly IconSymbol[];
  /** Resolves a subject; never `undefined`. */
  resolve(subject: IconSubject): ResolvedIcon;
  /** Resolves an explicit ref, falling back to the plain tile; never `undefined`. */
  resolveRef(ref: string): ResolvedIcon;
  /** The symbol for a ref, `undefined` when unknown to this provider. */
  symbol(ref: string): IconSymbol | undefined;
}

/** Options of {@link createIconProvider}. */
export interface IconProviderOptions {
  readonly vendors?: readonly VendorIconSet[];
  /** Type registry consulted for `(provider, type)`; the bundled one by default. */
  readonly registry?: TypeRegistry;
}

const RESERVED_SET_NAMES: ReadonlySet<string> = new Set(['lucide', 'carbon', 'kubernetes', 'cloudmap', 'lu', 'cb', 'k8s', 'cm']);

const isProviderId = (value: string): value is ProviderId => (PROVIDER_IDS as readonly string[]).includes(value);

const tileIcon = (): ResolvedIcon => Object.freeze({ ref: PLAIN_TILE.ref, symbolId: PLAIN_TILE.id, symbol: PLAIN_TILE, tier: 'tile', via: 'tile' });

const icon = (symbol: IconSymbol, tier: IconTier, via: IconResolution): ResolvedIcon =>
  Object.freeze({ ref: symbol.ref, symbolId: symbol.id, symbol, tier, via });

const tier1Icon = (ref: string | undefined, via: IconResolution): ResolvedIcon | undefined => {
  const symbol = ref === undefined ? undefined : tier1Symbol(ref);
  return symbol === undefined ? undefined : icon(symbol, 'tier1', via);
};

/** Validates a vendor set against the symbols already known; throws {@link IconsError}. */
const assertVendorSet = (set: VendorIconSet, known: ReadonlyMap<string, IconSymbol>): void => {
  if (RESERVED_SET_NAMES.has(set.name)) throw new IconsError('E_ICON_VENDOR_NAME_RESERVED', `Vendor set name "${set.name}" is reserved for Tier-1`);
  if (set.name.length === 0 || set.license.length === 0 || set.source.length === 0) {
    throw new IconsError('E_ICON_INVALID_SYMBOL', 'A vendor set needs a name, a licence and a source');
  }
  const seen = new Set<string>();
  for (const symbol of set.symbols) {
    assertValidSymbol(symbol);
    if (known.has(symbol.ref) || seen.has(symbol.ref)) throw new IconsError('E_ICON_REF_COLLISION', `Icon ref "${symbol.ref}" is already registered`);
    seen.add(symbol.ref);
  }
};

const resolveVendor = (vendors: readonly VendorIconSet[], subject: IconSubject): ResolvedIcon | undefined => {
  for (const set of vendors) {
    const ref = set.resolve(subject);
    const symbol = ref === undefined ? undefined : set.symbols.find((s) => s.ref === ref);
    if (symbol !== undefined) return icon(symbol, 'vendor', 'vendor');
  }
  return undefined;
};

/** Kind and category of the subject, completed from the registry row when provider and type are known. */
const taxonomyOf = (subject: IconSubject, registry: TypeRegistry): { icon?: string; kind?: string; category?: string } => {
  const row =
    subject.provider !== undefined && isProviderId(subject.provider) && subject.type !== undefined && subject.type.length > 0
      ? registry.resolve(subject.provider, subject.type)
      : undefined;
  return {
    ...(row?.icon === undefined ? {} : { icon: row.icon }),
    ...(subject.kind !== undefined ? { kind: subject.kind } : row === undefined ? {} : { kind: row.kind }),
    ...(subject.category !== undefined ? { category: subject.category } : row === undefined ? {} : { category: row.category }),
  };
};

/** Glyph of a documented category only: undocumented categories fall through to the plain tile. */
const categoryGlyph = (kind: string | undefined, category: string | undefined): string | undefined => {
  const effective = category ?? (kind !== undefined && isKnownKind(kind) ? categoryOf(kind) : undefined);
  return effective !== undefined && isKnownCategory(effective) ? CATEGORY_GLYPH[effective] : undefined;
};

const resolveTier1 = (subject: IconSubject, registry: TypeRegistry): ResolvedIcon => {
  const { icon: rowIcon, kind, category } = taxonomyOf(subject, registry);
  return (
    tier1Icon(rowIcon, 'registry') ??
    tier1Icon(kind === undefined ? undefined : glyphForKind(kind), 'kind') ??
    tier1Icon(categoryGlyph(kind, category), 'category') ??
    tileIcon()
  );
};

/** Builds a frozen provider over the given vendor sets (validated) and registry. */
export const createIconProvider = (options: IconProviderOptions = {}): IconProvider => {
  const registry = options.registry ?? defaultRegistry;
  const vendors: readonly VendorIconSet[] = Object.freeze([...(options.vendors ?? [])]);
  const known = new Map<string, IconSymbol>(TIER1_SYMBOLS.map((s) => [s.ref, s]));
  for (const set of vendors) {
    assertVendorSet(set, known);
    for (const symbol of set.symbols) known.set(symbol.ref, symbol);
  }
  const symbols: readonly IconSymbol[] = Object.freeze([...vendors.flatMap((v) => v.symbols), ...TIER1_SYMBOLS]);
  const symbol = (ref: string): IconSymbol | undefined => known.get(ref);
  const resolveRef = (ref: string): ResolvedIcon => {
    const hit = known.get(ref);
    if (hit === undefined) return tileIcon();
    return icon(hit, hit.set === 'cloudmap' ? 'tile' : tier1Symbol(ref) === undefined ? 'vendor' : 'tier1', 'explicit');
  };
  const resolve = (subject: IconSubject): ResolvedIcon => {
    const explicit = subject.icon === undefined ? undefined : known.get(subject.icon);
    if (explicit !== undefined) return resolveRef(explicit.ref);
    return resolveVendor(vendors, subject) ?? resolveTier1(subject, registry);
  };
  return Object.freeze({ vendors, symbols, resolve, resolveRef, symbol });
};

/** The Tier-1-only chain (no vendor artwork). */
export const defaultIconProvider: IconProvider = createIconProvider();

/**
 * Tier-2 hook: returns a NEW provider whose chain tries `set` after the vendor
 * sets already registered on `provider`. The input provider is left untouched.
 */
export const registerVendorIcons = (provider: IconProvider, set: VendorIconSet, registry?: TypeRegistry): IconProvider =>
  createIconProvider({ vendors: [...provider.vendors, set], ...(registry === undefined ? {} : { registry }) });

/** Resolves the icon of a resource-like subject; never `undefined`. */
export const resolveIcon = (subject: IconSubject, provider: IconProvider = defaultIconProvider): ResolvedIcon => provider.resolve(subject);
