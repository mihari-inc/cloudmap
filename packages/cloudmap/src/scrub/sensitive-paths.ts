// SPDX-License-Identifier: MIT

/**
 * Pass 1 of scrub: remove the paths Terraform marks as sensitive.
 * `sensitive_values` (from `terraform show -json`) mirrors the `values` object
 * with `true` at sensitive leaves; `sensitive_attributes` (tfstate v4) lists
 * paths of `{type: 'get_attr' | 'index', value}` steps over `attributes`. Both
 * markers are honoured at every object level, applied to the sibling
 * `values` / `attributes` object when present and to the object itself
 * otherwise, then removed. Callers may pass extra paths for the root.
 */
import type { Redaction, Step } from './tree.js';
import { childPath, indexPath, isPlainObject, mapObject, omitKey, rebuildArray, unchanged, withIndex } from './tree.js';

/** A path of object keys and array indexes, relative to the raw root. */
export type SensitivePath = ReadonlyArray<string | number>;

const SENSITIVE_VALUES = 'sensitive_values';
const SENSITIVE_ATTRIBUTES = 'sensitive_attributes';

const redaction = (path: string, rule: string): Redaction => ({ path, reason: 'sensitive_path', rule });

interface Removal {
  readonly value: unknown;
  readonly removed?: string;
}

/** Remove the leaf at `segments`: object keys are deleted, array elements become `null`. */
const removeAt = (value: unknown, segments: SensitivePath, i: number, path: string): Removal => {
  const segment = segments[i];
  const last = i === segments.length - 1;
  if (isPlainObject(value) && typeof segment === 'string' && Object.prototype.hasOwnProperty.call(value, segment)) {
    const at = childPath(path, segment);
    if (last) return { value: omitKey(value, segment), removed: at };
    const inner = removeAt(value[segment], segments, i + 1, at);
    return inner.removed === undefined ? { value } : { value: { ...value, [segment]: inner.value }, removed: inner.removed };
  }
  if (Array.isArray(value) && typeof segment === 'number' && Number.isInteger(segment) && segment >= 0 && segment < value.length) {
    const at = indexPath(path, segment);
    if (last) return { value: withIndex(value, segment, null), removed: at };
    const inner = removeAt(value[segment], segments, i + 1, at);
    return inner.removed === undefined ? { value } : { value: withIndex(value, segment, inner.value), removed: inner.removed };
  }
  return { value };
};

const removePaths = (value: unknown, paths: readonly SensitivePath[], path: string, rule: string): Step =>
  paths.reduce<Step>((acc, segments) => {
    if (segments.length === 0) return acc;
    const result = removeAt(acc.value, segments, 0, path);
    return result.removed === undefined ? acc : { value: result.value, redactions: [...acc.redactions, redaction(result.removed, rule)] };
  }, unchanged(value));

/** Paths marked `true` in a `sensitive_values` mirror. */
const mirrorPaths = (node: unknown, prefix: SensitivePath): readonly SensitivePath[] => {
  if (node === true) return [prefix];
  if (Array.isArray(node)) return node.flatMap((item, i) => mirrorPaths(item, [...prefix, i]));
  if (isPlainObject(node)) return Object.entries(node).flatMap(([key, item]) => mirrorPaths(item, [...prefix, key]));
  return [];
};

const attributeStep = (step: unknown): string | number | undefined => {
  if (!isPlainObject(step)) return undefined;
  if (step['type'] === 'get_attr' && typeof step['value'] === 'string') return step['value'];
  if (step['type'] === 'index' && typeof step['value'] === 'number' && Number.isInteger(step['value'])) return step['value'];
  return undefined;
};

/** Paths of a `sensitive_attributes` list; malformed entries are ignored. */
const attributePaths = (list: readonly unknown[]): readonly SensitivePath[] =>
  list.flatMap((entry) => {
    if (!Array.isArray(entry) || entry.length === 0) return [];
    const steps = entry.map(attributeStep);
    return steps.every((s): s is string | number => s !== undefined) ? [steps] : [];
  });

/** Apply one marker key of `object`: strip the mirrored paths from the sibling target (or the object) and drop the marker. */
const applyMarker = (step: Step, marker: string, target: string, path: string, toPaths: (node: unknown) => readonly SensitivePath[]): Step => {
  const object = step.value as Readonly<Record<string, unknown>>;
  if (!Object.prototype.hasOwnProperty.call(object, marker)) return step;
  const paths = toPaths(object[marker]);
  const prefixed = isPlainObject(object[target]) ? paths.map((p) => [target, ...p]) : paths;
  const stripped = removePaths(object, prefixed, path, marker);
  return {
    value: omitKey(stripped.value as Readonly<Record<string, unknown>>, marker),
    redactions: [...step.redactions, ...stripped.redactions, redaction(childPath(path, marker), marker)],
  };
};

const walk = (value: unknown, path: string): Step => {
  if (Array.isArray(value)) return rebuildArray(value, (item, i) => walk(item, indexPath(path, i)));
  if (!isPlainObject(value)) return unchanged(value);
  const withValues = applyMarker(unchanged(value), SENSITIVE_VALUES, 'values', path, (node) => (isPlainObject(node) ? mirrorPaths(node, []) : []));
  const withAttrs = applyMarker(withValues, SENSITIVE_ATTRIBUTES, 'attributes', path, (node) => (Array.isArray(node) ? attributePaths(node) : []));
  const children = mapObject(withAttrs.value as Readonly<Record<string, unknown>>, (key, child) => walk(child, childPath(path, key)));
  return { value: children.value, redactions: [...withAttrs.redactions, ...children.redactions] };
};

/** A marker key can only exist when its name occurs in the serialised value (a cheap native scan before the walk). */
const mayHaveMarkers = (value: unknown): boolean => {
  const text = JSON.stringify(value);
  return text.includes(SENSITIVE_VALUES) || text.includes(SENSITIVE_ATTRIBUTES);
};

/** Remove caller-supplied root paths (rule `option`), then every Terraform marker in the tree. */
export const stripSensitivePaths = (raw: unknown, sensitivePaths: readonly SensitivePath[] | undefined): Step => {
  const fromOptions = removePaths(raw, sensitivePaths ?? [], '', 'option');
  if (!mayHaveMarkers(fromOptions.value)) return fromOptions;
  const walked = walk(fromOptions.value, '');
  return { value: walked.value, redactions: [...fromOptions.redactions, ...walked.redactions] };
};
