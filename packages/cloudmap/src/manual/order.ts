// SPDX-License-Identifier: MIT

/**
 * Fractional indexing: an order key that lets a node be inserted between two
 * others without renumbering anything else, so "move this box above that one"
 * is one op in the log instead of a rewrite of every sibling.
 *
 * VENDORED ON PURPOSE, NOT DEPENDED ON. The obvious dependency is
 * `fractional-indexing@4.0.0`, which is published under CC0-1.0. CC0-1.0 is a
 * public-domain dedication rather than a licence: it is not OSI-approved, and
 * its §4(a) explicitly withholds any patent grant. This project chose not to
 * take on a runtime dependency with no patent peace even though the licence
 * gate (`scripts/lib/license-policy.mjs`) would technically accept it, so the
 * ~60 lines below are written here instead.
 *
 * The algorithm is the published one (David Greenspan, "Implementing Fractional
 * Indexing", 2021 — the base62 variant with an integer/fractional split and a
 * length-marking head character). It is implemented from that description; no
 * source from `fractional-indexing` or `rocicorp/fractional-indexing` is copied.
 *
 * A key is `<integer part><fractional part>`. The head character of the integer
 * part encodes both its sign and its length: `a`..`z` are positive parts of
 * length 2..27 and `A`..`Z` negative parts of length 27..2, which is why the
 * ASCII order of two whole keys is their numeric order — comparison is a plain
 * string `<`, never a parse.
 */
import { CloudmapError } from '../errors.js';

/** Error code raised when a bound handed to {@link generateKeyBetween} is not a valid key or not below the other. */
export const MANUAL_ORDER_INVALID = 'E_MANUAL_ORDER_INVALID';

/** Digits of an order key, in ascending ASCII order. */
export const ORDER_KEY_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Shape of an order key (the finer validation lives in {@link isOrderKey}). */
export const ORDER_KEY_PATTERN = /^[0-9A-Za-z]{2,}$/;

/** The key {@link generateKeyBetween} mints for the very first element of a list. */
export const FIRST_ORDER_KEY = 'a0';

const SMALLEST_INTEGER = 'A00000000000000000000000000';
const LAST_DIGIT = ORDER_KEY_ALPHABET[ORDER_KEY_ALPHABET.length - 1] as string;
const FIRST_DIGIT = ORDER_KEY_ALPHABET[0] as string;

const fail = (message: string): never => {
  throw new CloudmapError(MANUAL_ORDER_INVALID, message);
};

/** Length the head character claims for the integer part: `a`=2..`z`=27 positive, `Z`=2..`A`=27 negative. */
const integerLength = (head: string): number => {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  if (head >= 'A' && head <= 'Z') return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  return fail(`invalid order key head: ${JSON.stringify(head)}`);
};

const integerPart = (key: string): string => {
  const length = integerLength(key[0] ?? '');
  if (length > key.length) fail(`invalid order key (integer part is truncated): ${JSON.stringify(key)}`);
  return key.slice(0, length);
};

/** Whether `key` is a well-formed order key: parsable integer part, digits only, no trailing zero. */
export const isOrderKey = (key: string): boolean => {
  if (!ORDER_KEY_PATTERN.test(key) || key === SMALLEST_INTEGER) return false;
  const head = key[0] ?? '';
  const inRange = (head >= 'a' && head <= 'z') || (head >= 'A' && head <= 'Z');
  if (!inRange || integerLength(head) > key.length) return false;
  return !key.endsWith(FIRST_DIGIT) || key.length === integerLength(head);
};

const validate = (key: string, side: string): string => {
  if (!isOrderKey(key)) fail(`invalid ${side} order key: ${JSON.stringify(key)}`);
  return key;
};

/** Adds `delta` to the least significant digit, carrying left; `undefined` when the digits run out. */
const shiftDigits = (digits: readonly string[], delta: 1 | -1): readonly string[] | undefined => {
  const last = digits[digits.length - 1];
  if (last === undefined) return undefined;
  const index = ORDER_KEY_ALPHABET.indexOf(last) + delta;
  if (index >= 0 && index < ORDER_KEY_ALPHABET.length) return [...digits.slice(0, -1), ORDER_KEY_ALPHABET[index] as string];
  const carried = shiftDigits(digits.slice(0, -1), delta);
  return carried === undefined ? undefined : [...carried, delta === 1 ? FIRST_DIGIT : LAST_DIGIT];
};

/** The next integer part after `x`; `undefined` past the largest representable one. */
const incrementInteger = (x: string): string | undefined => {
  const head = x[0] as string;
  const shifted = shiftDigits([...x.slice(1)], 1);
  if (shifted !== undefined) return head + shifted.join('');
  if (head === 'z') return undefined;
  if (head === 'Z') return FIRST_ORDER_KEY;
  const next = String.fromCharCode(head.charCodeAt(0) + 1);
  const width = x.length - 1 + (next > 'a' ? 1 : -1);
  return next + FIRST_DIGIT.repeat(width);
};

/** The previous integer part before `x`; `undefined` past the smallest representable one. */
const decrementInteger = (x: string): string | undefined => {
  const head = x[0] as string;
  const shifted = shiftDigits([...x.slice(1)], -1);
  if (shifted !== undefined) return head + shifted.join('');
  if (head === 'A') return undefined;
  if (head === 'a') return `Z${LAST_DIGIT}`;
  const previous = String.fromCharCode(head.charCodeAt(0) - 1);
  const width = x.length - 1 + (previous < 'Z' ? 1 : -1);
  return previous + LAST_DIGIT.repeat(width);
};

/** A fractional string strictly between `a` and `b` (either may be empty / absent). */
const midpoint = (a: string, b: string | undefined): string => {
  if (b !== undefined && a >= b) fail(`order keys out of order: ${JSON.stringify(a)} >= ${JSON.stringify(b)}`);
  if (b !== undefined) {
    const shared = [...b].findIndex((digit, i) => (a[i] ?? FIRST_DIGIT) !== digit);
    const common = shared < 0 ? b.length : shared;
    if (common > 0) return b.slice(0, common) + midpoint(a.slice(common), b.slice(common));
  }
  const low = a === '' ? 0 : ORDER_KEY_ALPHABET.indexOf(a[0] as string);
  const high = b === undefined ? ORDER_KEY_ALPHABET.length : ORDER_KEY_ALPHABET.indexOf(b[0] as string);
  if (high - low > 1) return ORDER_KEY_ALPHABET[Math.round(0.5 * (low + high))] as string;
  if (b !== undefined && b.length > 1) return b.slice(0, 1);
  return (ORDER_KEY_ALPHABET[low] as string) + midpoint(a.slice(1), undefined);
};

/**
 * Mints a key that sorts strictly between `a` and `b` under plain string comparison.
 * `undefined` means "no bound on that side": `generateKeyBetween(undefined, undefined)`
 * is the first key of an empty list, `(last, undefined)` appends, `(undefined, first)`
 * prepends. Throws `CloudmapError(E_MANUAL_ORDER_INVALID)` when a bound is malformed
 * or the pair is not strictly ascending — it never returns a key equal to a bound.
 */
export const generateKeyBetween = (a: string | undefined, b: string | undefined): string => {
  const low = a === undefined ? undefined : validate(a, 'lower');
  const high = b === undefined ? undefined : validate(b, 'upper');
  if (low !== undefined && high !== undefined && low >= high) fail(`order keys out of order: ${JSON.stringify(low)} >= ${JSON.stringify(high)}`);
  if (low === undefined) {
    if (high === undefined) return FIRST_ORDER_KEY;
    const integer = integerPart(high);
    if (integer === SMALLEST_INTEGER) return integer + midpoint('', high.slice(integer.length));
    if (integer < high) return integer;
    return decrementInteger(integer) ?? fail('order keys exhausted below the smallest integer part');
  }
  const lowInteger = integerPart(low);
  const lowFraction = low.slice(lowInteger.length);
  if (high === undefined) return incrementInteger(lowInteger) ?? lowInteger + midpoint(lowFraction, undefined);
  const highInteger = integerPart(high);
  if (lowInteger === highInteger) return lowInteger + midpoint(lowFraction, high.slice(highInteger.length));
  const next = incrementInteger(lowInteger) ?? fail('order keys exhausted above the largest integer part');
  return next < high ? next : lowInteger + midpoint(lowFraction, undefined);
};
