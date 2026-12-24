// SPDX-License-Identifier: MIT

/**
 * Text measurement for label fitting.
 *
 * A flat "0.55 em per character" guess is wrong in both directions in the font
 * the PNG path actually rasterises with (`./fonts/AtkinsonHyperlegible-Regular.ttf`,
 * OFL 1.1): a dot advances 0.205 em and an `m` 0.841 em, so a dotted host name
 * was truncated with a quarter of its box unused while an upper-case name of the
 * same length overran the tile. {@link ADVANCE_EM} is that font's own `hmtx`
 * table for printable ASCII plus the ellipsis, frozen at 1/1000 em — the unit the
 * font is drawn in — so the serializer stays pure, synchronous and deterministic
 * and never has to open a font file.
 *
 * Anything outside the table (CJK, emoji, combining marks) falls back to
 * {@link DEFAULT_ADVANCE_EM}; the table is an aid to fitting, never a promise
 * about a host's own font stack.
 */

/** The ellipsis appended to a truncated label. */
export const ELLIPSIS = '…';

/** Advance used for a code point the table does not know. */
export const DEFAULT_ADVANCE_EM = 0.55;

/**
 * Advance width per code point, in em, read from the bundled font. Printable
 * ASCII (U+0020–U+007E), the no-break space and the ellipsis.
 */
export const ADVANCE_EM: Readonly<Record<string, number>> = Object.freeze({
  ' ': 0.28, '\u00a0': 0.28, '!': 0.281, '"': 0.301, '#': 0.655, '$': 0.594, '%': 0.927, '&': 0.705,
  "'": 0.16, '(': 0.3, ')': 0.3, '*': 0.433, '+': 0.602, ',': 0.205, '-': 0.368, '.': 0.205,
  '/': 0.377, '0': 0.648, '1': 0.402, '2': 0.549, '3': 0.574, '4': 0.614, '5': 0.583, '6': 0.598,
  '7': 0.51, '8': 0.615, '9': 0.598, ':': 0.205, ';': 0.205, '<': 0.553, '=': 0.602, '>': 0.553,
  '?': 0.52, '@': 0.78, 'A': 0.626, 'B': 0.619, 'C': 0.656, 'D': 0.673, 'E': 0.567, 'F': 0.548,
  'G': 0.71, 'H': 0.69, 'I': 0.414, 'J': 0.51, 'K': 0.627, 'L': 0.539, 'M': 0.82, 'N': 0.689,
  'O': 0.727, 'P': 0.601, 'Q': 0.753, 'R': 0.618, 'S': 0.596, 'T': 0.558, 'U': 0.69, 'V': 0.589,
  'W': 0.84, 'X': 0.623, 'Y': 0.595, 'Z': 0.607, '[': 0.315, '\\': 0.377, ']': 0.315, '^': 0.552,
  '_': 0.396, '`': 0.268, 'a': 0.526, 'b': 0.566, 'c': 0.5, 'd': 0.564, 'e': 0.539, 'f': 0.311,
  'g': 0.56, 'h': 0.546, 'i': 0.278, 'j': 0.254, 'k': 0.49, 'l': 0.239, 'm': 0.841, 'n': 0.546,
  'o': 0.552, 'p': 0.566, 'q': 0.576, 'r': 0.34, 's': 0.471, 't': 0.324, 'u': 0.536, 'v': 0.441,
  'w': 0.654, 'x': 0.461, 'y': 0.429, 'z': 0.46, '{': 0.319, '|': 0.233, '}': 0.319, '~': 0.555,
  [ELLIPSIS]: 0.696,
});

/** Advance of one code point in em, {@link DEFAULT_ADVANCE_EM} when unknown. */
export const advanceEm = (char: string): number => ADVANCE_EM[char] ?? DEFAULT_ADVANCE_EM;

/** Width of `text` at `fontSize`, in the same units as the scene. */
export const measureText = (text: string, fontSize: number): number =>
  [...text].reduce((sum, char) => sum + advanceEm(char), 0) * fontSize;

/** Where the ellipsis goes: at the end of the label, or in the middle of it. */
export type TruncationMode = 'end' | 'middle';

/** `count` code points of `text`, kept from the end, the start, or split around the ellipsis. */
const shorten = (points: readonly string[], count: number, mode: TruncationMode): string => {
  if (mode === 'end') return `${points.slice(0, count).join('')}${ELLIPSIS}`;
  const head = Math.ceil(count / 2);
  return `${points.slice(0, head).join('')}${ELLIPSIS}${points.slice(points.length - (count - head)).join('')}`;
};

/**
 * Longest form of `text` that fits `width` at `fontSize`, measured with
 * {@link ADVANCE_EM}.
 *
 * `mode: 'middle'` keeps a head and a tail around the ellipsis, so names that
 * differ only in their suffix (`…-004` / `…-007`) stay distinguishable. Returns
 * the ellipsis alone when not even one character fits.
 *
 * @param text - Already-sanitised display string; never mutated.
 * @param width - Space available, in scene units.
 * @param fontSize - Font size the text is drawn at.
 * @param mode - Where to drop characters (default `end`).
 * @returns `text`, or a truncated form of it ending/containing an ellipsis.
 */
export const fitText = (text: string, width: number, fontSize: number, mode: TruncationMode = 'end'): string => {
  if (measureText(text, fontSize) <= width) return text;
  const points = [...text];
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measureText(shorten(points, middle, mode), fontSize) <= width) low = middle;
    else high = middle - 1;
  }
  return low === 0 ? ELLIPSIS : shorten(points, low, mode);
};
