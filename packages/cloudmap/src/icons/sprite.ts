// SPDX-License-Identifier: MIT

/**
 * Sprite builders: one `<svg>` sheet of `<symbol>` elements (for a page) or the
 * bare `<symbol>` list (for the `<defs>` of an exported SVG). Output is sorted by
 * id and deduplicated, so equal inputs give byte-identical sheets.
 */
import { defaultIconProvider } from './provider.js';
import type { IconProvider } from './provider.js';
import type { IconRef, IconSymbol } from './symbol.js';

/** Options of {@link buildSprite} and {@link buildSymbolDefs}. */
export interface SpriteOptions {
  /** Refs to include; every symbol of the provider when omitted. Unknown refs contribute the plain tile. */
  readonly refs?: readonly IconRef[] | undefined;
  /** Provider whose symbols (vendor + Tier-1) are used; the default chain when omitted. */
  readonly provider?: IconProvider | undefined;
}

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Serialises one symbol as `<symbol id viewBox>body</symbol>`. */
export const buildSymbol = (symbol: IconSymbol): string =>
  `<symbol id="${escapeAttribute(symbol.id)}" viewBox="${escapeAttribute(symbol.viewBox)}">${symbol.body}</symbol>`;

/** The symbols selected by `options`, deduplicated and sorted by id. */
export const selectSymbols = (options: SpriteOptions = {}): readonly IconSymbol[] => {
  const provider = options.provider ?? defaultIconProvider;
  const picked = options.refs === undefined ? provider.symbols : options.refs.map((ref) => provider.resolveRef(ref).symbol);
  const byId = new Map(picked.map((s) => [s.id, s]));
  return Object.freeze([...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
};

/** The `<symbol>` elements only, ready to be inlined in an SVG `<defs>`. */
export const buildSymbolDefs = (refs?: readonly IconRef[], provider?: IconProvider): string =>
  selectSymbols({ refs, provider }).map(buildSymbol).join('');

/** One hidden `<svg>` sheet carrying every selected `<symbol>` (inject once per page, then `<use href="#ic-…">`). */
export const buildSprite = (options: SpriteOptions = {}): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true" data-cloudmap-sprite="1">${selectSymbols(options).map(buildSymbol).join('')}</svg>`;
