// SPDX-License-Identifier: MIT

/**
 * The isometric tile set: six generic solids cloudmap draws itself, for the boxes
 * a flat glyph cannot describe.
 *
 * WHY A SECOND SET AT ALL. The Tier-1 glyphs (`../tier1.ts`) are flat line icons.
 * Laid on the top face of a box, a flat outline reads as a sticker on a lid; what
 * an isometric map wants at that spot is a SOLID - the shape that says "this is a
 * drum, not a slab" from across the room. Isoflow's generic isopack (MIT,
 * https://github.com/markmanx/isoflow) is the reference for the idea and for the
 * vocabulary of shapes; NO artwork and no code was taken from it, nothing was
 * fetched over the network, and it is not a dependency of this package. Every
 * path below was drawn here, is MIT like the rest of our own work, and is
 * therefore free to be projected (`./policy.ts`).
 *
 * WHY NOT IN THE TIER-1 TABLE. These symbols are not part of the resolution chain
 * and are not in `TIER1_SYMBOLS`: adding them would change what every 2D document
 * inlines and move every committed golden for a set of shapes only the isometric
 * writer asks for. The iso renderer inlines the ones it needs through
 * {@link buildIsoSymbolDefs} instead, and their attribution is already the
 * "cloudmap tiles" line - same set, same licence, same source.
 *
 * Bodies are geometry in `currentColor`, with no fill, no embedded raster and no
 * link, so a host theme paints them and `../symbol.ts`'s safety check passes.
 */
import { categoryOf } from '../../model/kinds.js';
import type { Kind } from '../../model/kinds.js';
import type { KnownCategory } from '../../model/kinds.js';
import { buildSymbol } from '../sprite.js';
import type { IconRef, IconSymbol } from '../symbol.js';
import { symbolIdOf } from '../symbol.js';
import { CLOUDMAP_SOURCE } from '../tier1.js';

const tile = (name: string, body: string): IconSymbol =>
  Object.freeze({
    ref: `iso:${name}`,
    id: symbolIdOf(`iso:${name}`),
    viewBox: '0 0 24 24',
    body,
    license: 'MIT',
    source: CLOUDMAP_SOURCE,
    set: 'cloudmap',
  });

const OUTLINE = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"';
const SEAM = 'fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"';

/** The six solids, in ref order. */
export const ISO_TILE_SYMBOLS: readonly IconSymbol[] = Object.freeze([
  // A cube seen from the standard camera: the hexagonal silhouette plus the three
  // edges that meet at its centre - the minimum a reader needs to see a volume.
  tile('cube', `<path d="M12 2 21 7v10l-9 5-9-5V7z" ${OUTLINE}/><path d="M12 12 21 7M12 12 3 7M12 12v10" ${SEAM}/>`),
  tile('drum', `<ellipse cx="12" cy="6" rx="9" ry="4" ${OUTLINE}/><path d="M3 6v12a9 4 0 0 0 18 0V6" ${OUTLINE}/><path d="M3 12a9 4 0 0 0 18 0" ${SEAM}/>`),
  tile('ring', `<ellipse cx="12" cy="12" rx="10" ry="5" ${OUTLINE}/><ellipse cx="12" cy="12" rx="4" ry="2" ${SEAM}/>`),
  tile('slab', `<path d="M12 4 22 9.5 12 15 2 9.5z" ${OUTLINE}/><path d="M2 9.5V13l10 5.5L22 13V9.5" ${OUTLINE}/>`),
  tile('stack', `<path d="M12 2.5 21 7l-9 4.5L3 7z" ${OUTLINE}/><path d="M3 11.5 12 16l9-4.5" ${SEAM}/><path d="M3 16 12 20.5 21 16" ${SEAM}/>`),
  tile('wedge', `<path d="M4 18 12 7l8 11z" ${OUTLINE}/><path d="M12 7 14 4l8 11-2 3M14 4 4 18" ${SEAM}/>`),
]);

/** Refs of the set, in id order. */
export const ISO_TILE_REFS: readonly IconRef[] = Object.freeze(ISO_TILE_SYMBOLS.map((symbol) => symbol.ref));

const BY_REF: ReadonlyMap<string, IconSymbol> = new Map(ISO_TILE_SYMBOLS.map((symbol) => [symbol.ref, symbol]));

/**
 * Which solid stands for a category. Categories, not kinds - the registry is what
 * classifies a provider-native type, and a second list of kinds here would drift
 * away from it the first time one is added.
 */
const CATEGORY_TILE: Readonly<Record<KnownCategory, string>> = Object.freeze({
  compute: 'iso:cube',
  storage: 'iso:drum',
  database: 'iso:drum',
  networking: 'iso:slab',
  dns: 'iso:slab',
  management: 'iso:slab',
  messaging: 'iso:stack',
  security: 'iso:wedge',
  access_control: 'iso:wedge',
  monitoring: 'iso:ring',
  devops: 'iso:cube',
  ai: 'iso:cube',
  unknown: 'iso:cube',
});

/** The solid a kind is drawn as; the cube for anything the taxonomy does not place. */
export const isoTileRef = (kind: Kind): IconRef => CATEGORY_TILE[categoryOf(kind)] ?? 'iso:cube';

/** The symbol behind an `iso:` ref, `undefined` for anything else. */
export const isoTileSymbol = (ref: string): IconSymbol | undefined => BY_REF.get(ref);

/** The `<symbol>` elements for the iso refs of `refs`, deduplicated and in id order. */
export const buildIsoSymbolDefs = (refs: readonly IconRef[]): string => {
  const picked = new Map<string, IconSymbol>();
  for (const ref of refs) {
    const symbol = BY_REF.get(ref);
    if (symbol !== undefined) picked.set(symbol.id, symbol);
  }
  return [...picked.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(buildSymbol).join('');
};
