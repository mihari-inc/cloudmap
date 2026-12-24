// SPDX-License-Identifier: MIT

/**
 * Identity helpers of the v1 contract: resource ids, urns, akas and content hashes.
 *
 * Everything here is universal (WebCrypto `subtle.digest` with a plain-JavaScript
 * fallback, `TextEncoder`) so the model runs unchanged in Node, workers, Deno,
 * Bun and browsers — secure origin or not.
 */
import type { ProviderId } from './resource.js';

/** Length of a resource id (26 base32 characters = 130 bits). */
export const RESOURCE_ID_LENGTH = 26;

/** Shape of a resource id: RFC 4648 §6 alphabet, lower case, no padding. */
export const RESOURCE_ID_PATTERN = /^[a-z2-7]{26}$/;

/** Shape of a sha256 hex digest (`rawHash`, `contentHash`, `Snapshot.id`). */
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const BASE32_BITS = 5;
const BYTE_BITS = 8;
const BASE32_MASK = 0x1f;
const ACCUMULATOR_MASK = 0xffff;

/** RFC 4648 §6 base32, lower-case alphabet `a-z2-7`, without `=` padding. */
export const base32Encode = (bytes: Uint8Array): string => {
  const state = bytes.reduce(
    (acc, byte) => {
      const value = ((acc.value << BYTE_BITS) | byte) & ACCUMULATOR_MASK;
      const bits = acc.bits + BYTE_BITS;
      const chunks = Math.floor(bits / BASE32_BITS);
      const emitted = Array.from({ length: chunks }, (_, i) => {
        const shift = bits - BASE32_BITS * (i + 1);
        return BASE32_ALPHABET[(value >>> shift) & BASE32_MASK] ?? '';
      }).join('');
      return { value, bits: bits - chunks * BASE32_BITS, out: acc.out + emitted };
    },
    { value: 0, bits: 0, out: '' },
  );
  if (state.bits === 0) return state.out;
  return state.out + (BASE32_ALPHABET[(state.value << (BASE32_BITS - state.bits)) & BASE32_MASK] ?? '');
};

const toBytes = (input: string | Uint8Array): Uint8Array =>
  typeof input === 'string' ? new TextEncoder().encode(input) : input;

/**
 * SHA-256 digest bytes: WebCrypto where it exists, plain JavaScript where it does
 * not.
 *
 * `crypto.subtle` is only exposed on a SECURE CONTEXT. A browser on a plain-http
 * origin that is not localhost — a self-hosted Mihari reached as
 * `http://intranet-host:3000`, or the CI e2e job's `http://test-api:3000` — has
 * `crypto` but no `subtle`, and every digest here would throw: no resource id,
 * no blueprint id, so the designer could not draw a single box there. The
 * fallback is loaded on demand so a secure origin never pays for it — the model
 * sits in the host's main chunk, and that chunk is on a byte budget.
 */
// `Uint8Array<ArrayBuffer>`, not the bare generic: `BufferSource` refuses a view
// that might sit on a SharedArrayBuffer, and the copy above guarantees it does not.
const digest = async (buffer: Uint8Array<ArrayBuffer>): Promise<Uint8Array> => {
  const subtle = globalThis.crypto?.subtle;
  if (subtle !== undefined) return new Uint8Array(await subtle.digest('SHA-256', buffer));
  const { sha256 } = await import('./sha256.js');
  return sha256(buffer);
};

/** SHA-256 digest bytes. */
export const sha256Bytes = async (input: string | Uint8Array): Promise<Uint8Array> => {
  const bytes = toBytes(input);
  const buffer = new Uint8Array(bytes.byteLength);
  buffer.set(bytes);
  return digest(buffer);
};

/** SHA-256 digest, lower-case hex. */
export const sha256Hex = async (input: string | Uint8Array): Promise<string> =>
  Array.from(await sha256Bytes(input), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Resource identity recipe (normative, part of the v1 contract):
 * `base32(sha256(providerId + '|' + typeKey + '|' + account + '|' + nativeId)).slice(0, 26)`.
 *
 * Inputs are joined with a single `|`, UTF-8 encoded, never trimmed or normalised.
 * `providerId` is the target cloud after alias resolution (`terraform` only for
 * unaliased rows); `typeKey` is the verbatim type for AWS/Azure/GCP and `group/Kind`
 * without the version for Kubernetes (see {@link typeKeyOf}).
 */
export const resourceId = async (
  providerId: ProviderId,
  typeKey: string,
  account: string,
  nativeId: string,
): Promise<string> =>
  base32Encode(await sha256Bytes(`${providerId}|${typeKey}|${account}|${nativeId}`)).slice(0, RESOURCE_ID_LENGTH);

const K8S_CORE_GROUP = 'core';
const K8S_SYNTHETIC_PREFIX = 'cm::';
const K8S_VERSION_PATTERN = /^v\d+((alpha|beta)\d+)?$/;

/**
 * Version-less Kubernetes type key: `apps/v1/Deployment` → `apps/Deployment`,
 * `v1/Pod` → `core/Pod`. Synthetic (`cm::`) and already-keyed values pass through.
 */
export const k8sTypeKey = (type: string): string => {
  if (type.startsWith(K8S_SYNTHETIC_PREFIX)) return type;
  const segments = type.split('/');
  if (segments.length === 2) {
    const [first = '', kind = ''] = segments;
    return K8S_VERSION_PATTERN.test(first) ? `${K8S_CORE_GROUP}/${kind}` : type;
  }
  if (segments.length === 3) {
    const [group = '', version = '', kind = ''] = segments;
    return K8S_VERSION_PATTERN.test(version) ? `${group}/${kind}` : type;
  }
  return type;
};

/** The `typeKey` hashed into a resource id for a provider-native `type`. */
export const typeKeyOf = (providerId: ProviderId, type: string): string =>
  providerId === 'kubernetes' ? k8sTypeKey(type) : type;

const URN_PREFIX = 'cm';
const URN_GLOBAL_REGION = 'global';
const URN_MIN_SEGMENTS = 6;

/** Parts of a `cm:<provider>:<account>:<region|global>:<type>:<local>` urn. */
export interface UrnParts {
  readonly provider: ProviderId;
  readonly account: string;
  /** Region or zone; `global` when absent. */
  readonly region?: string;
  /** Provider-native type, verbatim (`AWS::EC2::Instance`, `apps/v1/Deployment`). */
  readonly type: string;
  /** Provider-local identifier (instance id, `namespace/name`); `:` is percent-encoded in the urn. */
  readonly local: string;
}

const COLON = ':';
const ENCODED_COLON = '%3A';

/** `account` and `local` never carry a raw `:` inside a urn (e.g. `tf:<lineage>` accounts). */
const encodeSegment = (segment: string): string => segment.replaceAll(COLON, ENCODED_COLON);
const decodeSegment = (segment: string): string => segment.replaceAll(ENCODED_COLON, COLON);

/**
 * Builds a urn; `region` defaults to `global`. `:` inside `account` or `local` is
 * written `%3A`; the type stays verbatim (AWS types legitimately contain `::`).
 */
export const buildUrn = (parts: UrnParts): string =>
  [
    URN_PREFIX,
    parts.provider,
    encodeSegment(parts.account),
    parts.region ?? URN_GLOBAL_REGION,
    parts.type,
    encodeSegment(parts.local),
  ].join(COLON);

const PROVIDER_SET: ReadonlySet<string> = new Set(['aws', 'azure', 'gcp', 'kubernetes', 'terraform']);

/**
 * Parses a urn produced by {@link buildUrn}. The type may contain `:` (AWS types do);
 * the local part is everything after the last `:`. Returns `undefined` when malformed.
 */
export const parseUrn = (urn: string): UrnParts | undefined => {
  const segments = urn.split(COLON);
  if (segments.length < URN_MIN_SEGMENTS || segments[0] !== URN_PREFIX) return undefined;
  const [, provider = '', account = '', region = '', ...rest] = segments;
  if (!PROVIDER_SET.has(provider) || account === '' || region === '') return undefined;
  const local = rest.at(-1) ?? '';
  const type = rest.slice(0, -1).join(COLON);
  if (type === '' || local === '') return undefined;
  return { provider: provider as ProviderId, account: decodeSegment(account), region, type, local: decodeSegment(local) };
};

/** Returns a new akas array with `more` appended, de-duplicated, order preserved. */
export const addAkas = (akas: readonly string[], ...more: readonly string[]): string[] =>
  Array.from(new Set([...akas, ...more]));

/** Entity linking is a lookup on `akas` (and `nativeId`), never on `name`. */
export const hasAka = (resource: { readonly nativeId: string; readonly akas: readonly string[] }, aka: string): boolean =>
  resource.nativeId === aka || resource.akas.includes(aka);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasToJson = (value: unknown): value is { toJSON(): unknown } =>
  typeof value === 'object' && value !== null && typeof (value as { toJSON?: unknown }).toJSON === 'function';

const canonicalValue = (value: unknown): string => {
  if (hasToJson(value)) return canonicalValue(value.toJSON());
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalValue(v))).join(',')}]`;
  if (isPlainObject(value)) {
    const entries = Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalValue(value[k])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

/** Deterministic JSON: object keys sorted recursively, `undefined` members dropped. */
export const canonicalJson = (value: unknown): string => canonicalValue(value);

/** `rawHash` of a resource: sha256 hex of the canonical JSON of `raw`. */
export const rawHash = async (raw: unknown): Promise<string> => sha256Hex(canonicalJson(raw));

/** The resource fields that participate in {@link contentHash}. */
export interface ContentHashResource {
  readonly id: string;
  readonly rawHash: string;
  readonly parentId: string | null;
  readonly tags: Readonly<Record<string, string>>;
  readonly state: string;
  readonly exposure: string;
  readonly network?: unknown;
  readonly size?: unknown;
  readonly cost?: { readonly hints?: unknown } | undefined;
}

/** The relationship fields that participate in {@link contentHash}. */
export interface ContentHashRelationship {
  readonly key: string;
  readonly confidence: string;
  readonly attrs?: unknown;
}

/** Input of {@link contentHash}: any snapshot-like object. */
export interface ContentHashInput {
  readonly resources: readonly ContentHashResource[];
  readonly relationships: readonly ContentHashRelationship[];
}

const byKey = <T>(select: (item: T) => string) => (a: T, b: T): number => (select(a) < select(b) ? -1 : select(a) > select(b) ? 1 : 0);

/**
 * Content hash of a snapshot (normative): sha256 hex of the canonical JSON of
 * `{ resources: sortBy(id) → { id, rawHash, parentId, tags, state, exposure, network, size, costHints },
 *    relationships: sortBy(key) → { key, confidence, attrs } }`.
 * Provenance, timestamps, coverage and stats never participate, so two pushes of an
 * unchanged estate hash identically. `Snapshot.id` is this value.
 */
export const contentHash = async (snapshot: ContentHashInput): Promise<string> => {
  const resources = [...snapshot.resources].sort(byKey((r) => r.id)).map((r) => ({
    id: r.id,
    rawHash: r.rawHash,
    parentId: r.parentId,
    tags: r.tags,
    state: r.state,
    exposure: r.exposure,
    network: r.network,
    size: r.size,
    costHints: r.cost?.hints,
  }));
  const relationships = [...snapshot.relationships]
    .sort(byKey((r) => r.key))
    .map((r) => ({ key: r.key, confidence: r.confidence, attrs: r.attrs }));
  return sha256Hex(canonicalJson({ resources, relationships }));
};
