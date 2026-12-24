// SPDX-License-Identifier: MIT

/**
 * Tier-1 symbols bundled with the package: the generated Lucide / Carbon /
 * Kubernetes cherry-pick plus the cloudmap-drawn plain tile every resolution
 * ends on. No vendor (AWS / Azure / GCP) artwork is ever part of this table.
 */
import type { IconRef, IconSymbol } from './symbol.js';
import { symbolIdOf } from './symbol.js';
import { TIER1_GENERATED } from './tier1.generated.js';

/** Ref of the plain tile, the last link of the resolution chain. */
export const PLAIN_TILE_REF: IconRef = 'cm:tile';

/** Repository URL used as the source of cloudmap-drawn artwork. */
export const CLOUDMAP_SOURCE = 'https://github.com/mihari-inc/cloudmap';

/** The plain tile: a rounded square outline with a centre dot (cloudmap original, MIT). */
export const PLAIN_TILE: IconSymbol = Object.freeze({
  ref: PLAIN_TILE_REF,
  id: symbolIdOf(PLAIN_TILE_REF),
  viewBox: '0 0 24 24',
  body:
    '<rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>' +
    '<circle cx="12" cy="12" r="2" fill="currentColor"/>',
  license: 'MIT',
  source: CLOUDMAP_SOURCE,
  set: 'cloudmap',
});

/** Every bundled symbol, generated glyphs first, the plain tile last. */
export const TIER1_SYMBOLS: readonly IconSymbol[] = Object.freeze([...TIER1_GENERATED, PLAIN_TILE]);

const BY_REF: ReadonlyMap<string, IconSymbol> = new Map(TIER1_SYMBOLS.map((s) => [s.ref, s]));

/** The bundled symbol for a ref, `undefined` when the ref is not Tier-1. */
export const tier1Symbol = (ref: string): IconSymbol | undefined => BY_REF.get(ref);

/** Whether a ref is a bundled Tier-1 symbol. */
export const hasTier1Symbol = (ref: string): boolean => BY_REF.has(ref);
