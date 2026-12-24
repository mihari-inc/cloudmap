// SPDX-License-Identifier: MIT

/**
 * Kubernetes quantities (`2`, `1930m`, `3963084Ki`, `20Gi`) as the plain
 * numbers the model's `size` block wants: cpu in cores, memory in mebibytes,
 * storage in gibibytes. Unparseable input is `undefined`, never an error and
 * never a zero that would read as "no capacity".
 */
import { asNumber, asString } from './json.js';

const SUFFIXES: Readonly<Record<string, number>> = Object.freeze({
  m: 1e-3,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  Ei: 1024 ** 6,
});

const QUANTITY = /^(-?\d+(?:\.\d+)?)([a-zA-Z]{1,2})?$/;

/** A quantity as a plain number in its base unit (cores, bytes), or `undefined`. */
export const parseQuantity = (value: unknown): number | undefined => {
  const direct = asNumber(value);
  if (direct !== undefined) return direct;
  const text = asString(value)?.trim();
  const match = text === undefined ? null : QUANTITY.exec(text);
  const digits = match?.[1];
  if (digits === undefined) return undefined;
  const suffix = match?.[2];
  const factor = suffix === undefined ? 1 : SUFFIXES[suffix];
  return factor === undefined ? undefined : Number(digits) * factor;
};

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** A cpu quantity in cores (`1930m` → 1.93). */
export const parseCpu = (value: unknown): number | undefined => {
  const cores = parseQuantity(value);
  return cores === undefined ? undefined : Number(cores.toFixed(3));
};

/** A memory quantity in mebibytes (`512Mi` → 512). */
export const parseMemoryMb = (value: unknown): number | undefined => {
  const bytes = parseQuantity(value);
  return bytes === undefined ? undefined : Number((bytes / MIB).toFixed(2));
};

/** A storage quantity in gibibytes (`20Gi` → 20). */
export const parseStorageGb = (value: unknown): number | undefined => {
  const bytes = parseQuantity(value);
  return bytes === undefined ? undefined : Number((bytes / GIB).toFixed(3));
};
