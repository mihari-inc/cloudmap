// SPDX-License-Identifier: MIT

/**
 * `scrub()` — the data-minimisation contract every normaliser, importer and
 * ingest path runs before a snapshot is persisted or pushed:
 *
 * 1. drop every path Terraform marks sensitive (`sensitive_values`, `sensitive_attributes`, caller paths);
 * 2. replace environment-variable values by a marker (names kept) and drop keys that are sensitive by name;
 * 3. keep only the per-type raw allowlist (a type without a rule keeps nothing);
 * 4. replace secret-shaped strings (`AKIA…`, `-----BEGIN`, connection strings, bearer tokens …)
 *    and high-entropy values under credential-like keys by the marker;
 * 5. cap `raw` at 32 KB.
 *
 * Every function is pure: inputs are never mutated and, when nothing had to
 * change, the very same object is returned. `rawHash` and the snapshot id are
 * re-derived when `raw` changed, so `Snapshot.id === contentHash(snapshot)` holds
 * after scrubbing.
 */
import { canonicalJson, contentHash, rawHash } from '../model/ids.js';
import type { ProviderId, Resource } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import { DEFAULT_RAW_ALLOWLIST, applyAllowlist, lookupAllowlistRule } from './allowlist.js';
import type { RawAllowlist } from './allowlist-types.js';
import { applyKeyRules } from './key-rules.js';
import { redactStrings } from './redact-strings.js';
import { type SensitivePath, stripSensitivePaths } from './sensitive-paths.js';
import type { Redaction, Step } from './tree.js';
import { isPlainObject, omitKey, unchanged } from './tree.js';

export { REDACTED_MARKER } from './patterns.js';
export type { Redaction, RedactionReason } from './tree.js';
export type { SensitivePath } from './sensitive-paths.js';
export {
  DEFAULT_RAW_ALLOWLIST,
  K8S_ANNOTATION_PREFIXES,
  KEEP_ALL,
  allowlistProtects,
  applyAllowlist,
  lookupAllowlistRule,
  mergeAllowlist,
} from './allowlist.js';
export type { RawAllowlist, RawAllowlistRule } from './allowlist-types.js';
export { SECRET_PATTERNS, findSecretPattern, isHighEntropySecret, sensitiveKeyRule, shannonEntropy } from './patterns.js';
export type { SecretPattern } from './patterns.js';

/** Maximum size of a resource's `raw` after scrubbing (canonical JSON, UTF-8 bytes). */
export const MAX_RAW_BYTES = 32 * 1024;

/** Options shared by every entry point. */
export interface ScrubOptions {
  /** Replaces {@link DEFAULT_RAW_ALLOWLIST}; build one with `mergeAllowlist` to extend it. */
  readonly allowlist?: RawAllowlist;
  /** Replaces {@link MAX_RAW_BYTES}. */
  readonly maxRawBytes?: number;
}

/** Options of {@link scrubRaw}: importers pass the sensitive paths they parsed. */
export interface ScrubRawOptions extends ScrubOptions {
  readonly sensitivePaths?: readonly SensitivePath[];
}

/** What {@link scrubRaw} needs to find the allowlist rule. */
export interface ScrubTypeRef {
  readonly provider: ProviderId;
  readonly type: string;
}

export interface ScrubRawResult {
  readonly raw: unknown;
  readonly redactions: readonly Redaction[];
}

export interface ScrubTagsResult {
  readonly tags: Readonly<Record<string, string>>;
  readonly redactions: readonly Redaction[];
}

export interface ScrubResourceResult {
  readonly resource: Resource;
  readonly redactions: readonly Redaction[];
}

export interface ScrubResult {
  readonly snapshot: Snapshot;
  readonly redactions: readonly Redaction[];
}

const encoder = new TextEncoder();
const byteSize = (value: unknown): number => encoder.encode(canonicalJson(value)).length;
/** UTF-8 never needs more than three bytes per UTF-16 code unit, so a short `JSON.stringify` proves the cap is met. */
const MAX_BYTES_PER_CODE_UNIT = 3;
const fitsCap = (value: unknown, maxBytes: number): boolean =>
  JSON.stringify(value).length * MAX_BYTES_PER_CODE_UNIT <= maxBytes || byteSize(value) <= maxBytes;
const capRedaction = (path: string): Redaction => ({ path, reason: 'raw_cap', rule: 'max_raw_bytes' });

/** Drop the largest top-level keys until the canonical JSON fits; non-objects that do not fit become `null`. */
const capRaw = (value: unknown, maxBytes: number): Step => {
  if (fitsCap(value, maxBytes)) return unchanged(value);
  if (!isPlainObject(value) || Object.keys(value).length === 0) return { value: null, redactions: [capRedaction('')] };
  const largest = Object.entries(value).reduce((best, entry) => (byteSize(entry[1]) > byteSize(best[1]) ? entry : best));
  const rest = capRaw(omitKey(value, largest[0]), maxBytes);
  return { value: rest.value, redactions: [capRedaction(largest[0]), ...rest.redactions] };
};

const EMPTY_RULE = Object.freeze({ keep: [] as readonly string[] });

/**
 * Scrub one `raw` value for a resource type. Returns the original reference
 * when nothing had to change.
 */
export const scrubRaw = (raw: unknown, ref: ScrubTypeRef, options: ScrubRawOptions = {}): ScrubRawResult => {
  if (raw === null || raw === undefined) return { raw, redactions: [] };
  const rule = lookupAllowlistRule(options.allowlist ?? DEFAULT_RAW_ALLOWLIST, ref.provider, ref.type);
  const paths = stripSensitivePaths(raw, options.sensitivePaths);
  const keys = applyKeyRules(paths.value, rule);
  const allowed = applyAllowlist(keys.value, rule ?? EMPTY_RULE);
  const allowlisted: Step = {
    value: allowed.value,
    redactions: allowed.dropped.map((path) => ({ path, reason: 'not_allowlisted', rule: 'allowlist' })),
  };
  const strings = redactStrings(allowlisted.value, '', undefined);
  const capped = capRaw(strings.value, options.maxRawBytes ?? MAX_RAW_BYTES);
  const redactions = [paths, keys, allowlisted, strings, capped].flatMap((step) => step.redactions);
  return redactions.length === 0 ? { raw, redactions } : { raw: capped.value, redactions };
};

/** Redact secret-shaped and high-entropy tag values. Returns the original reference when nothing changed. */
export const scrubTags = (tags: Readonly<Record<string, string>>): ScrubTagsResult => {
  const steps = Object.entries(tags).map(([key, value]) => ({ key, step: redactStrings(value, `tags.${key}`, key) }));
  const redactions = steps.flatMap(({ step }) => step.redactions);
  if (redactions.length === 0) return { tags, redactions };
  return { tags: Object.fromEntries(steps.map(({ key, step }) => [key, step.value as string])), redactions };
};

const stamp = (redactions: readonly Redaction[], resourceId: string, field: 'raw' | 'tags'): readonly Redaction[] =>
  redactions.map((r) => ({ ...r, resourceId, field }));

/**
 * Scrub one resource (`raw` and `tags`); `rawHash` is recomputed when `raw`
 * changed. Returns the same resource object when nothing had to change.
 */
export const scrubResource = async (resource: Resource, options: ScrubOptions = {}): Promise<ScrubResourceResult> => {
  const raw = scrubRaw(resource.raw, resource, options);
  const tags = scrubTags(resource.tags);
  const redactions = [...stamp(raw.redactions, resource.id, 'raw'), ...stamp(tags.redactions, resource.id, 'tags')];
  if (redactions.length === 0) return { resource, redactions };
  const hash = raw.redactions.length === 0 ? resource.rawHash : await rawHash(raw.raw);
  return { resource: { ...resource, raw: raw.raw, tags: tags.tags, rawHash: hash }, redactions };
};

/**
 * Scrub every resource of a snapshot. When anything changed the snapshot id is
 * re-derived with `contentHash`; otherwise the same snapshot object is returned.
 */
export const scrub = async (snapshot: Snapshot, options: ScrubOptions = {}): Promise<ScrubResult> => {
  const results = await Promise.all(snapshot.resources.map((resource) => scrubResource(resource, options)));
  const redactions = results.flatMap((result) => result.redactions);
  if (redactions.length === 0) return { snapshot, redactions };
  const resources = results.map((result) => result.resource);
  const id = await contentHash({ resources, relationships: snapshot.relationships });
  return { snapshot: { ...snapshot, resources, id }, redactions };
};
