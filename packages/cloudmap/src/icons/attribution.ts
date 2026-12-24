// SPDX-License-Identifier: MIT

/**
 * Attribution lines for an About panel: one entry per icon set bundled in the
 * package, plus the vendor sets a host registered at runtime.
 */
import { defaultIconProvider } from './provider.js';
import type { IconProvider, VendorIconSet } from './provider.js';
import type { IconSymbol } from './symbol.js';
import { CLOUDMAP_SOURCE, TIER1_SYMBOLS } from './tier1.js';
import { TIER1_GENERATOR } from './tier1.generated.js';

/** One attribution line. */
export interface IconAttribution {
  /** Display name of the set. */
  readonly name: string;
  /** SPDX identifier (`NOASSERTION` for proprietary artwork terms). */
  readonly spdx: string;
  /** Human licence title. */
  readonly license: string;
  /** Upstream URL. */
  readonly source: string;
  /** Copyright holder, when known. */
  readonly copyright?: string;
  /** Number of symbols of the set present in the sprite. */
  readonly count: number;
  /** Extra wording required or recommended by the upstream licence. */
  readonly notes?: string;
}

const countOf = (symbols: readonly IconSymbol[], set: string): number => symbols.filter((s) => s.set === set).length;

/** Attribution of the four Tier-1 sets bundled with the package. */
export const ICON_ATTRIBUTIONS: readonly IconAttribution[] = Object.freeze([
  Object.freeze({
    name: 'Lucide',
    spdx: 'ISC',
    license: 'ISC License',
    source: 'https://lucide.dev',
    copyright: 'Lucide Contributors',
    count: countOf(TIER1_SYMBOLS, 'lucide'),
    notes: `Cherry-picked from @iconify-json/lucide ${TIER1_GENERATOR.sources.lucide}.`,
  }),
  Object.freeze({
    name: 'Carbon Icons',
    spdx: 'Apache-2.0',
    license: 'Apache License 2.0',
    source: 'https://github.com/carbon-design-system/carbon/tree/main/packages/icons',
    copyright: 'IBM Corp.',
    count: countOf(TIER1_SYMBOLS, 'carbon'),
    notes: `Cherry-picked from @iconify-json/carbon ${TIER1_GENERATOR.sources.carbon}.`,
  }),
  Object.freeze({
    name: 'Kubernetes Icons Set',
    spdx: 'Apache-2.0',
    license: 'Apache License 2.0 (option of the Apache-2.0 OR CC-BY-4.0 dual licence)',
    source: `https://github.com/kubernetes/community/tree/${TIER1_GENERATOR.sources.kubernetes}/icons`,
    copyright: 'The Kubernetes Authors',
    count: countOf(TIER1_SYMBOLS, 'kubernetes'),
    notes:
      'The Kubernetes logo is a registered trademark of The Linux Foundation; its use as a trademark is subject to the Linux Foundation Trademark Usage Guidelines.',
  }),
  Object.freeze({
    name: 'cloudmap tiles',
    spdx: 'MIT',
    license: 'MIT License',
    source: CLOUDMAP_SOURCE,
    count: countOf(TIER1_SYMBOLS, 'cloudmap'),
  }),
]);

const vendorAttribution = (set: VendorIconSet): IconAttribution =>
  Object.freeze({ name: set.name, spdx: set.license, license: set.license, source: set.source, count: set.symbols.length });

/** Tier-1 attributions followed by one line per vendor set registered on `provider`. */
export const iconAttributions = (provider: IconProvider = defaultIconProvider): readonly IconAttribution[] =>
  Object.freeze([...ICON_ATTRIBUTIONS, ...provider.vendors.map(vendorAttribution)]);
