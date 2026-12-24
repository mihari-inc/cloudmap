// SPDX-License-Identifier: MIT

/**
 * One Terraform instance → one normalised {@link Resource}. Identity first
 * (`nativeId`, `akas`, engine id), so the second pass can resolve containment
 * and edges by alias, then the scrubbed body.
 *
 * `nativeId` follows the identity rule of `docs/model.md`: when the alias table maps the type
 * onto a live provider type, the identifier the live provider would report is
 * used (`arn` on AWS, lower-cased `id` on Azure, `self_link` on GCP) so a
 * declared row and a live row hash to the same engine id and merge. Anything
 * else — an unaliased type, or a planned resource whose id is still unknown —
 * falls back to `tf:<address>`. The Terraform address is always an `aka`.
 */
import { buildUrn, rawHash, resourceId } from '../model/ids.js';
import type { Resource, Scope, Source } from '../model/resource.js';
import { REDACTED_MARKER, findSecretPattern, isHighEntropySecret, scrubRaw, scrubTags } from '../scrub/index.js';
import type { Redaction, ScrubOptions } from '../scrub/index.js';
import type { ResolvedIacType } from '../registry/index.js';
import { resolveIacType } from '../registry/index.js';
import { parseArn, readBoolean, readState, readStateRaw, readString, readStringMap, readStrings, regionOfZone } from './attributes.js';
import { costFactsOf } from './cost.js';
import { AKA_PATHS } from './inframap-rules.js';
import type { BuildInput, TfAttributes, TfInstance } from './types.js';

/** Prefix of the synthetic identifier built from a Terraform address. */
export const TF_ADDRESS_PREFIX = 'tf:';

/** `tf:<address>` — the identifier every imported row carries, as `nativeId` or as an aka. */
export const addressId = (address: string): string => `${TF_ADDRESS_PREFIX}${address}`;

/** Everything the second pass needs about an instance whose identity is settled. */
export interface ResourceDraft {
  readonly instance: TfInstance;
  /** Attributes after the sensitive-path pass; safe to read, still unfiltered by the allowlist. */
  readonly attributes: TfAttributes;
  readonly resolved: ResolvedIacType;
  readonly id: string;
  readonly nativeId: string;
  readonly akas: readonly string[];
  readonly scope: Scope;
}

/**
 * Sources the shared builder may stamp on a row. `manual` is the HCL reader's, and only
 * its: source code is an ASSERTION, not an observation (ADR-20), so a row read from a
 * `.tf` file may never claim `terraform-state`. `BuildInput` stays narrower on purpose —
 * `buildSnapshot` only ever stamps a format that was actually observed.
 */
export type BuildSource = BuildInput['source'] | Extract<Source, 'manual'>;

/** Shared, immutable context of one import. */
export interface BuildContext {
  readonly source: BuildSource;
  /** Alias table the type names of this document are read against; `terraform` when absent. */
  readonly format?: BuildInput['format'];
  readonly observedAt: string;
  readonly defaultAccount: string;
  readonly defaultRegion?: string;
  readonly scrub?: ScrubOptions;
}

const nativeIdOf = (resolved: ResolvedIacType, attributes: TfAttributes, address: string): string => {
  const fallback = addressId(address);
  if (!resolved.aliased) return fallback;
  switch (resolved.provider) {
    case 'aws':
      return readString(attributes, 'arn') ?? fallback;
    case 'azure':
      return readString(attributes, 'id')?.toLowerCase() ?? fallback;
    case 'gcp':
      return readString(attributes, 'self_link') ?? readString(attributes, 'id') ?? fallback;
    case 'kubernetes':
      return readString(attributes, 'metadata[].uid') ?? fallback;
    case 'terraform':
      return fallback;
  }
};

const akasOf = (attributes: TfAttributes, address: string, nativeId: string): readonly string[] => {
  const candidates = [addressId(address), ...AKA_PATHS.flatMap((path) => readStrings(attributes, path))];
  const kept = candidates.filter((aka) => aka !== nativeId && findSecretPattern(aka) === undefined);
  return Array.from(new Set(kept));
};

/**
 * A scope member is a grouping key, so a secret-shaped one is dropped rather
 * than marked: the field then falls back to the import default.
 */
const plainScopeValue = (value: string | undefined): string | undefined =>
  value === undefined || findSecretPattern(value) !== undefined ? undefined : value;

const scopeOf = (attributes: TfAttributes, resolved: ResolvedIacType, ctx: BuildContext): Scope => {
  const arn = readString(attributes, 'arn');
  const parts = arn === undefined ? undefined : parseArn(arn);
  const zone = plainScopeValue(readString(attributes, 'availability_zone'));
  const account = parts?.account !== undefined && parts.account !== '' ? parts.account : ctx.defaultAccount;
  const region = [
    parts?.region,
    zone === undefined ? undefined : regionOfZone(zone),
    plainScopeValue(readString(attributes, 'region')),
    ctx.defaultRegion,
  ].find((value): value is string => value !== undefined && value !== '');
  return {
    provider: resolved.provider,
    account,
    ...(resolved.global === true || region === undefined ? {} : { region }),
    ...(zone === undefined ? {} : { zone }),
  };
};

/** Display name: the Terraform local name, with the `count`/`for_each` key appended. */
export const displayName = (instance: TfInstance): string =>
  instance.indexKey === null ? instance.name : `${instance.name}[${instance.indexKey}]`;

/** Resolves the type and identity of one instance; nothing here depends on the other instances. */
export const draftResource = async (instance: TfInstance, attributes: TfAttributes, ctx: BuildContext): Promise<ResourceDraft> => {
  const resolved = resolveIacType(instance.type, ctx.format ?? 'terraform');
  const nativeId = nativeIdOf(resolved, attributes, instance.address);
  const scope = scopeOf(attributes, resolved, ctx);
  const id = await resourceId(resolved.provider, resolved.typeKey, scope.account, nativeId);
  return { instance, attributes, resolved, id, nativeId, akas: akasOf(attributes, instance.address, nativeId), scope };
};

const DNS_PATHS = Object.freeze(['dns_name', 'private_dns', 'public_dns', 'endpoint', 'address']);
const hostOnly = (value: string): string => value.split(':')[0] ?? value;

const MAX_PORT = 65_535;

const readPorts = (attributes: TfAttributes): readonly number[] => {
  const value = attributes['port'];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_PORT ? [value] : [];
};

/** The resource field a redaction is relative to, without the `undefined` of the optional property. */
type RedactedField = NonNullable<Redaction['field']>;

/** A scalar after the secret check, with the redaction it produced. */
interface ScalarStep {
  readonly value: string;
  readonly redaction?: Redaction;
}

/** Values read at `paths` after the secret check, with every redaction they produced. */
interface ListStep {
  readonly values: readonly string[];
  readonly redactions: readonly Redaction[];
}

const PRIVATE_IP_PATHS = Object.freeze(['private_ip', 'private_ips']);
const PUBLIC_IP_PATHS = Object.freeze(['public_ip', 'public_ips']);

/**
 * Pass 4 of the scrub contract (`SECRET_PATTERNS`, then the entropy rule keyed
 * on the destination field) applied to one scalar on its way into a typed
 * `Resource` field. `network` and `stateRaw` are read straight from the
 * attributes, which have only been through the sensitive-marker pass, so a
 * secret sitting under a generic, provider-reused key (`endpoint`, `address`,
 * `status` …) would otherwise never meet the layer `raw` and `tags` go through.
 */
const scrubScalar = (value: string, path: string, field: RedactedField): ScalarStep => {
  const pattern = findSecretPattern(value);
  if (pattern !== undefined) return { value: REDACTED_MARKER, redaction: { path, reason: 'secret_pattern', rule: pattern, field } };
  if (isHighEntropySecret(path, value)) return { value: REDACTED_MARKER, redaction: { path, reason: 'high_entropy', rule: 'entropy', field } };
  return { value };
};

/** {@link scrubScalar} over every string read at `attributePaths`, under the `network` destination field. */
const scrubReads = (attributes: TfAttributes, attributePaths: readonly string[], fieldPath: string): ListStep => {
  const steps = attributePaths
    .flatMap((attribute) => readStrings(attributes, attribute))
    .map((value, index) => scrubScalar(value, `${fieldPath}[${index}]`, 'network'));
  return { values: steps.map((step) => step.value), redactions: steps.flatMap((step) => (step.redaction === undefined ? [] : [step.redaction])) };
};

/** {@link networkOf}: the network facts and what the secret check removed from them. */
interface NetworkStep {
  readonly network: Resource['network'];
  readonly redactions: readonly Redaction[];
}

const networkOf = (attributes: TfAttributes): NetworkStep => {
  const privateIps = scrubReads(attributes, PRIVATE_IP_PATHS, 'network.privateIps');
  const publicIps = scrubReads(attributes, PUBLIC_IP_PATHS, 'network.publicIps');
  const dns = scrubReads(attributes, DNS_PATHS, 'network.dnsNames');
  const ports = readPorts(attributes);
  const redactions = [...privateIps.redactions, ...publicIps.redactions, ...dns.redactions];
  if (privateIps.values.length + publicIps.values.length + dns.values.length + ports.length === 0) return { network: undefined, redactions };
  return {
    network: {
      privateIps: Array.from(new Set(privateIps.values)),
      publicIps: Array.from(new Set(publicIps.values)),
      dnsNames: Array.from(new Set(dns.values.map(hostOnly))),
      ...(ports.length === 0 ? {} : { ports: Array.from(new Set(ports)).sort((a, b) => a - b) }),
    },
    redactions,
  };
};

/** The verbatim status string after the secret check. */
const stateRawOf = (attributes: TfAttributes): ScalarStep | undefined => {
  const raw = readStateRaw(attributes);
  return raw === undefined ? undefined : scrubScalar(raw, 'stateRaw', 'state');
};

const exposureOf = (attributes: TfAttributes): Resource['exposure'] => {
  if (readBoolean(attributes, 'publicly_accessible') === true) return 'public';
  if (readBoolean(attributes, 'internal') === false) return 'public';
  if (readStrings(attributes, 'public_ip').length > 0) return 'public';
  if (readBoolean(attributes, 'publicly_accessible') === false || readBoolean(attributes, 'internal') === true) return 'internal';
  return 'unknown';
};

/** What {@link finishResource} produces. */
export interface FinishedResource {
  readonly resource: Resource;
  readonly redactions: readonly Redaction[];
}

/** Structural fields the second pass computed for a draft. */
export interface Containment {
  readonly parentId: string | null;
  readonly placement?: Resource['placement'];
}

/** Completes a draft into a validated-shape {@link Resource}; `raw`, `tags`, `network` and `stateRaw` go through the scrub. */
export const finishResource = async (draft: ResourceDraft, ctx: BuildContext, containment: Containment): Promise<FinishedResource> => {
  const ref = { provider: draft.resolved.provider, type: draft.resolved.type };
  const raw = scrubRaw(draft.attributes, ref, ctx.scrub ?? {});
  const tags = scrubTags(readStringMap(draft.attributes, 'tags'));
  const network = networkOf(draft.attributes);
  const stateRaw = stateRawOf(draft.attributes);
  // The price-shaped facts this document already carried. Read from the
  // attributes, never defaulted: see `cost.ts` for why a missing hint must stay
  // missing rather than become a confident wrong price.
  const cost = costFactsOf(draft.resolved.type, draft.attributes);
  const resource: Resource = {
    id: draft.id,
    urn: buildUrn({
      provider: draft.resolved.provider,
      account: draft.scope.account,
      ...(draft.scope.region === undefined ? {} : { region: draft.scope.region }),
      type: draft.resolved.type,
      local: draft.nativeId,
    }),
    nativeId: draft.nativeId,
    akas: [...draft.akas],
    provider: draft.resolved.provider,
    type: draft.resolved.type,
    kind: draft.resolved.kind,
    category: draft.resolved.category,
    service: draft.resolved.service,
    name: displayName(draft.instance),
    scope: draft.scope,
    parentId: containment.parentId,
    ...(containment.placement === undefined ? {} : { placement: containment.placement }),
    state: readState(draft.attributes),
    ...(stateRaw === undefined ? {} : { stateRaw: stateRaw.value }),
    tags: tags.tags,
    ...(network.network === undefined ? {} : { network: network.network }),
    exposure: exposureOf(draft.attributes),
    ...(cost.size === undefined ? {} : { size: cost.size }),
    ...(cost.hints === undefined ? {} : { cost: { hints: cost.hints } }),
    raw: raw.raw,
    rawHash: await rawHash(raw.raw),
    provenance: { source: ctx.source, observedAt: ctx.observedAt },
  };
  const stamp = (redactions: readonly Redaction[], field: RedactedField): readonly Redaction[] =>
    redactions.map((r) => ({ ...r, resourceId: draft.id, field }));
  return {
    resource,
    redactions: [
      ...stamp(raw.redactions, 'raw'),
      ...stamp(tags.redactions, 'tags'),
      ...stamp(network.redactions, 'network'),
      ...stamp(stateRaw?.redaction === undefined ? [] : [stateRaw.redaction], 'state'),
    ],
  };
};
