// SPDX-License-Identifier: MIT

/**
 * Pure readers over Terraform attribute objects: dotted paths with an optional
 * `[]` array step, ARN parsing, and the two sensitive-marker shapes Terraform
 * emits (`sensitive_values` mirrors and `sensitive_attributes` step lists).
 * Nothing here throws or mutates its input.
 */
import type { SensitivePath } from '../scrub/index.js';
import type { State } from '../model/resource.js';
import type { TfAttributes } from './types.js';

const ARRAY_STEP = '[]';

/** `true` for a non-null, non-array object. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `vpc_config[].vpc_id` → `['vpc_config', '[]', 'vpc_id']`. */
const splitPath = (path: string): readonly string[] =>
  path.split('.').flatMap((token) => {
    const arrays = token.match(/\[\]/g)?.length ?? 0;
    const key = token.slice(0, token.length - arrays * ARRAY_STEP.length);
    return [...(key === '' ? [] : [key]), ...Array<string>(arrays).fill(ARRAY_STEP)];
  });

const stepInto = (values: readonly unknown[], segment: string): readonly unknown[] =>
  segment === ARRAY_STEP
    ? values.flatMap((value) => (Array.isArray(value) ? value : []))
    : values.flatMap((value) => (isRecord(value) ? [value[segment]] : []));

/** Every value reachable at `path`; the empty array when the path does not exist. */
export const readPath = (value: unknown, path: string): readonly unknown[] =>
  splitPath(path).reduce<readonly unknown[]>(stepInto, [value]).filter((v) => v !== undefined && v !== null);

const flattenStrings = (value: unknown): readonly string[] => {
  if (typeof value === 'string') return value === '' ? [] : [value];
  if (Array.isArray(value)) return value.flatMap(flattenStrings);
  return [];
};

/** Non-empty strings at `path`; a list attribute is flattened, so `security_groups` yields its members. */
export const readStrings = (attributes: unknown, path: string): readonly string[] =>
  readPath(attributes, path).flatMap(flattenStrings);

/** The first non-empty string at `path`. */
export const readString = (attributes: unknown, path: string): string | undefined => readStrings(attributes, path)[0];

/** `true` when the attribute is the boolean `true`. */
export const readBoolean = (attributes: unknown, path: string): boolean | undefined => {
  const value = readPath(attributes, path)[0];
  return typeof value === 'boolean' ? value : undefined;
};

/** String-valued members of a map attribute (`tags`); other value types are skipped. */
export const readStringMap = (attributes: unknown, path: string): Readonly<Record<string, string>> => {
  const value = readPath(attributes, path)[0];
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as const] : [])));
};

/** The five leading fields of an ARN; `undefined` when the string is not one. */
export interface ArnParts {
  readonly partition: string;
  readonly service: string;
  readonly region: string;
  readonly account: string;
  readonly resource: string;
}

const ARN_SEGMENTS = 6;

/** `arn:aws:ec2:eu-west-1:000000000000:vpc/vpc-0a1b` → its parts; never throws. */
export const parseArn = (value: string): ArnParts | undefined => {
  const parts = value.split(':');
  if (parts.length < ARN_SEGMENTS || parts[0] !== 'arn') return undefined;
  const [, partition = '', service = '', region = '', account = '', ...rest] = parts;
  if (partition === '' || service === '') return undefined;
  return { partition, service, region, account, resource: rest.join(':') };
};

/** Paths marked `true` in a `sensitive_values` / `after_sensitive` mirror. */
export const sensitivePathsFromMirror = (mirror: unknown, prefix: SensitivePath = []): readonly SensitivePath[] => {
  if (mirror === true) return prefix.length === 0 ? [] : [prefix];
  if (Array.isArray(mirror)) return mirror.flatMap((item, i) => sensitivePathsFromMirror(item, [...prefix, i]));
  if (isRecord(mirror)) return Object.entries(mirror).flatMap(([key, item]) => sensitivePathsFromMirror(item, [...prefix, key]));
  return [];
};

const attributeStep = (step: unknown): string | number | undefined => {
  if (!isRecord(step)) return undefined;
  if (step['type'] === 'get_attr' && typeof step['value'] === 'string') return step['value'];
  if (step['type'] === 'index' && typeof step['value'] === 'number' && Number.isInteger(step['value'])) return step['value'];
  return undefined;
};

/** Paths of a tfstate v4 `sensitive_attributes` list; malformed entries are ignored. */
export const sensitivePathsFromAttributeList = (list: unknown): readonly SensitivePath[] => {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    if (!Array.isArray(entry) || entry.length === 0) return [];
    const steps = entry.map(attributeStep);
    return steps.every((s): s is string | number => s !== undefined) ? [steps] : [];
  });
};

const STATE_MAP: Readonly<Record<string, State>> = Object.freeze({
  running: 'running',
  active: 'running',
  stopped: 'stopped',
  stopping: 'stopped',
  pending: 'pending',
  provisioning: 'pending',
  terminated: 'terminated',
  deleted: 'terminated',
  available: 'available',
  creating: 'creating',
  deleting: 'deleting',
  failed: 'error',
  error: 'error',
});

const STATE_PATHS = Object.freeze(['instance_state', 'status', 'state']);

/** Lifecycle state from the usual Terraform status attributes; `unknown` when none matches. */
export const readState = (attributes: TfAttributes): State => {
  const raw = STATE_PATHS.flatMap((path) => readStrings(attributes, path))[0];
  return raw === undefined ? 'unknown' : (STATE_MAP[raw.toLowerCase()] ?? 'unknown');
};

/** The verbatim status string, when there is one. */
export const readStateRaw = (attributes: TfAttributes): string | undefined =>
  STATE_PATHS.flatMap((path) => readStrings(attributes, path))[0];

const AZ_SUFFIX = /^(?<region>[a-z]{2}(-[a-z]+)+-\d)[a-z]$/;

/** Region implied by an availability zone (`eu-west-1a` → `eu-west-1`). */
export const regionOfZone = (zone: string): string | undefined => AZ_SUFFIX.exec(zone)?.groups?.['region'];
