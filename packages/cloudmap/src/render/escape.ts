// SPDX-License-Identifier: MIT

/**
 * XML escaping and label hygiene. Every host string — a resource name, a tag, a
 * zone, a badge label, a relationship type — is customer-controlled and ends up
 * in the DOM of a browser, so it passes through exactly one of these helpers
 * before it reaches a document. Nothing here ever produces markup.
 */

/** Maximum number of code points a rendered label keeps (the last one is an ellipsis). */
export const MAX_LABEL_LENGTH = 256;

const ELLIPSIS = '…';

const ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
});

/** C0 controls, DEL and the C1 block — never legal in an XML document. */
const isControl = (code: number): boolean => code <= 0x1f || (code >= 0x7f && code <= 0x9f);

/** Bidi embeddings/overrides (U+202A–U+202E) and isolates (U+2066–U+2069). */
const isBidi = (code: number): boolean => (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);

/** Space, tab, line feed, vertical tab, form feed and carriage return. */
const isSpace = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d);

/** Escapes the five XML entities. Never decodes, so escaping twice is safe. */
export const escapeXml = (value: string): string => value.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);

/** Drops control characters and bidi overrides; keeps everything else untouched. */
export const stripUnsafe = (value: string): string =>
  [...value].filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return !isControl(code) && !isBidi(code);
  }).join('');

/** Value of an XML attribute: control characters removed, entities escaped. */
export const escapeAttr = (value: string): string => escapeXml(stripUnsafe(value));

/**
 * Display form of a host string: controls and bidi overrides removed, every
 * whitespace run collapsed to one space, trimmed and truncated at
 * {@link MAX_LABEL_LENGTH} code points with an ellipsis. Idempotent.
 */
export const sanitizeLabel = (value: string, maxLength: number = MAX_LABEL_LENGTH): string => {
  const flattened = [...value]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      if (isSpace(code)) return ' ';
      return isControl(code) || isBidi(code) ? '' : char;
    })
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim();
  const points = [...flattened];
  return points.length <= maxLength ? flattened : `${points.slice(0, Math.max(maxLength - 1, 0)).join('')}${ELLIPSIS}`;
};

/** {@link sanitizeLabel} then {@link escapeXml}: the only way a host string becomes text. */
export const escapeLabel = (value: string, maxLength: number = MAX_LABEL_LENGTH): string =>
  escapeXml(sanitizeLabel(value, maxLength));
