// SPDX-License-Identifier: MIT

/**
 * Icon symbols: the unit of the `./icons` subpath. A symbol is one `<symbol>` of
 * the SVG sprite, addressed by an icon ref `<set>:<name>` (`lu:box`, `cb:gateway`,
 * `k8s:pod`, `cm:tile`, or a vendor set registered at runtime).
 */
import { CloudmapError } from '../errors.js';
import type { CloudmapErrorOptions } from '../errors.js';
import type { IconRef } from '../render/scene.js';

export type { IconRef } from '../render/scene.js';

/** Shape of an icon ref: lower-case set prefix, colon, kebab-case name. */
export const ICON_REF_PATTERN = /^[a-z][a-z0-9]*:[a-z0-9][a-z0-9-]*$/;

/** Shape of a `<symbol>` viewBox: four numbers separated by single spaces. */
export const VIEW_BOX_PATTERN = /^-?\d+(\.\d+)? -?\d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)?$/;

/** The provenance tier a resolved icon comes from. */
export type IconTier = 'vendor' | 'tier1' | 'tile';

/** One `<symbol>` of the sprite, with its provenance. */
export interface IconSymbol {
  /** Icon ref (`lu:box`). */
  readonly ref: IconRef;
  /** DOM id of the `<symbol>` (`ic-lu-box`), see {@link symbolIdOf}. */
  readonly id: string;
  /** `viewBox` attribute of the `<symbol>`. */
  readonly viewBox: string;
  /** Inner SVG markup of the `<symbol>` (no `<svg>` wrapper). */
  readonly body: string;
  /** SPDX licence identifier of the artwork (`MIT`, `ISC`, `Apache-2.0`, `NOASSERTION`). */
  readonly license: string;
  /** URL of the upstream artwork. */
  readonly source: string;
  /** Icon set the symbol belongs to (`lucide`, `carbon`, `kubernetes`, `cloudmap`, or a vendor name). */
  readonly set: string;
}

/** A parsed icon ref. */
export interface ParsedIconRef {
  readonly set: string;
  readonly name: string;
}

/** Error raised by the icons subpath; `code` is one of the `E_ICON_*` identifiers. */
export class IconsError extends CloudmapError {
  override readonly name = 'IconsError';

  constructor(code: string, message: string, options?: CloudmapErrorOptions) {
    super(code, message, options);
  }
}

/** Whether `value` is a well-formed icon ref. */
export const isIconRef = (value: string): value is IconRef => ICON_REF_PATTERN.test(value);

/** Splits `set:name`; `undefined` when the ref is malformed. */
export const parseIconRef = (ref: string): ParsedIconRef | undefined => {
  if (!isIconRef(ref)) return undefined;
  const colon = ref.indexOf(':');
  return Object.freeze({ set: ref.slice(0, colon), name: ref.slice(colon + 1) });
};

/** DOM id of the `<symbol>` for a ref: `lu:box` -> `ic-lu-box`. */
export const symbolIdOf = (ref: IconRef): string => `ic-${ref.replace(':', '-')}`;

/** Markup that must never appear in a symbol body (scripts, handlers, links, embeds). */
const UNSAFE_BODY = /<script|<foreignobject|<image|<iframe|<use\b|javascript:|\son[a-z]+\s*=|href\s*=|<a[\s>]/i;

/** Whether a symbol body is free of scripts, event handlers, links and embeds. */
export const isSafeBody = (body: string): boolean => body.length > 0 && !UNSAFE_BODY.test(body);

/** Validates a symbol; throws an {@link IconsError} (`E_ICON_INVALID_REF` / `E_ICON_INVALID_SYMBOL` / `E_ICON_UNSAFE_BODY`). */
export const assertValidSymbol = (symbol: IconSymbol): void => {
  if (!isIconRef(symbol.ref)) throw new IconsError('E_ICON_INVALID_REF', `Malformed icon ref "${symbol.ref}" (expected <set>:<name>)`);
  if (symbol.id !== symbolIdOf(symbol.ref)) {
    throw new IconsError('E_ICON_INVALID_SYMBOL', `Symbol id "${symbol.id}" must be "${symbolIdOf(symbol.ref)}" for ref "${symbol.ref}"`);
  }
  if (!VIEW_BOX_PATTERN.test(symbol.viewBox)) throw new IconsError('E_ICON_INVALID_SYMBOL', `Invalid viewBox "${symbol.viewBox}" for "${symbol.ref}"`);
  if (symbol.license.length === 0 || symbol.source.length === 0 || symbol.set.length === 0) {
    throw new IconsError('E_ICON_INVALID_SYMBOL', `Symbol "${symbol.ref}" needs a licence, a source and a set`);
  }
  if (!isSafeBody(symbol.body)) throw new IconsError('E_ICON_UNSAFE_BODY', `Symbol "${symbol.ref}" body contains scripts, handlers, links or embeds`);
};
