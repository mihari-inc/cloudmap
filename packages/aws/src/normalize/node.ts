// SPDX-License-Identifier: MIT

/**
 * One API object → one normalised {@link Resource}.
 *
 * Every handler funnels through {@link buildNode}, so the identity rules of
 * 03-ARCHITECTURE.md §4 are applied in exactly one place: the ARN is the
 * `nativeId`, the engine id is `resourceId(provider, typeKey, account, nativeId)`,
 * `kind`/`category`/`service` come from the registry (never from the handler),
 * and every string that reaches `akas`, `tags`, `network` or `raw` goes through
 * the engine's `scrub()` first.
 *
 * `parentId` is always `null` here: containment is derived once for the whole
 * batch by the engine's `buildContainment()`, which is the only component that
 * can see the whole tree.
 */
import { REDACTED_MARKER, buildUrn, findSecretPattern, rawHash, resourceId, scrubRaw, scrubTags } from '@mihari/cloudmap';
import type { Exposure, Resource, State } from '@mihari/cloudmap';

import { DEFAULT_PARTITION } from '../arn.js';
import { AWS_RAW_ALLOWLIST } from './allowlist.js';
import { resolveAwsType } from './registry.js';
import { toState } from './state.js';

/** Network facts of a node, before de-duplication. */
export interface NetworkInput {
  readonly privateIps?: readonly string[] | undefined;
  readonly publicIps?: readonly string[] | undefined;
  readonly dnsNames?: readonly string[] | undefined;
  readonly ports?: readonly number[] | undefined;
}

/** Everything a handler knows about one API object. */
export interface NodeInput {
  /** CloudFormation type name, e.g. `AWS::EC2::Instance`. */
  readonly type: string;
  /** The ARN; handlers build it with `buildArn()` when the API returns a bare id. */
  readonly nativeId: string;
  readonly name: string;
  /** Cross-system aliases: instance id, ENI id, DNS names, addresses. */
  readonly akas?: readonly string[] | undefined;
  /** Omitted (or ignored, for a registry-global type) means the `global` pseudo-region. */
  readonly region?: string | undefined;
  readonly zone?: string | undefined;
  /** Overrides the scan's account, for a resource owned by another one. */
  readonly account?: string | undefined;
  /** The API's lifecycle string; mapped by `toState()` and kept verbatim. */
  readonly stateRaw?: string | undefined;
  /** Overrides the state derived from `stateRaw`. */
  readonly state?: State | undefined;
  readonly tags?: Readonly<Record<string, string>> | undefined;
  readonly network?: NetworkInput | undefined;
  readonly exposure?: Exposure | undefined;
  readonly size?: Resource['size'] | undefined;
  readonly placement?: Resource['placement'] | undefined;
  readonly createdAt?: string | undefined;
  /** The API object; filtered by the per-type allowlist before it is stored. */
  readonly raw: unknown;
}

/** Immutable facts shared by every node of one scan. */
export interface NodeContext {
  readonly account: string;
  readonly partition: string;
  /** ISO-8601 instant stamped on every `provenance.observedAt`. */
  readonly observedAt: string;
}

/** Builds a {@link NodeContext}, filling the partition in. */
export const nodeContext = (input: {
  readonly account: string;
  readonly partition?: string;
  readonly observedAt: string;
}): NodeContext =>
  Object.freeze({
    account: input.account,
    partition: input.partition ?? DEFAULT_PARTITION,
    observedAt: input.observedAt,
  });

/** An aka is a lookup key, so a secret-shaped one is dropped rather than marked. */
const cleanAkas = (akas: readonly string[], nativeId: string): readonly string[] =>
  Array.from(new Set(akas.filter((aka) => aka !== '' && aka !== nativeId && findSecretPattern(aka) === undefined)));

const unique = (values: readonly string[] | undefined): readonly string[] =>
  Array.from(new Set((values ?? []).filter((value) => value !== '')));

const networkOf = (input: NetworkInput | undefined): Resource['network'] => {
  if (input === undefined) return undefined;
  const privateIps = unique(input.privateIps);
  const publicIps = unique(input.publicIps);
  const dnsNames = unique(input.dnsNames);
  const ports = Array.from(new Set(input.ports ?? [])).sort((a, b) => a - b);
  if (privateIps.length + publicIps.length + dnsNames.length + ports.length === 0) return undefined;
  return {
    privateIps: [...privateIps],
    publicIps: [...publicIps],
    dnsNames: [...dnsNames],
    ...(ports.length === 0 ? {} : { ports }),
  };
};

/** Network facts are also akas: an address is how another system names this resource. */
const networkAkas = (input: NetworkInput | undefined): readonly string[] => [
  ...unique(input?.privateIps),
  ...unique(input?.publicIps),
  ...unique(input?.dnsNames),
];

const stateOf = (input: NodeInput): State => input.state ?? toState(input.stateRaw);

const tagsWithoutSecrets = (tags: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> =>
  scrubTags(tags ?? {}).tags;

/**
 * Normalises one API object.
 *
 * @param ctx - the scan-wide facts.
 * @param input - what the handler read from the API.
 * @returns a {@link Resource} with `parentId: null`; containment runs later.
 */
export const buildNode = async (ctx: NodeContext, input: NodeInput): Promise<Resource> => {
  const resolved = resolveAwsType(input.type);
  const account = input.account ?? ctx.account;
  const region = resolved.global === true ? undefined : input.region;
  const id = await resourceId('aws', resolved.typeKey, account, input.nativeId);
  const raw = scrubRaw(input.raw, { provider: 'aws', type: resolved.type }, { allowlist: AWS_RAW_ALLOWLIST });
  const network = networkOf(input.network);
  const akas = cleanAkas([...(input.akas ?? []), ...networkAkas(input.network)], input.nativeId);
  const tags = tagsWithoutSecrets(input.tags);
  const stateRaw = input.stateRaw === undefined ? undefined : scrubValue(input.stateRaw);
  return Object.freeze({
    id,
    urn: buildUrn({
      provider: 'aws',
      account,
      ...(region === undefined ? {} : { region }),
      type: resolved.type,
      local: input.nativeId,
    }),
    nativeId: input.nativeId,
    akas: [...akas],
    provider: 'aws' as const,
    type: resolved.type,
    kind: resolved.kind,
    category: resolved.category,
    service: resolved.service,
    name: input.name,
    scope: {
      provider: 'aws' as const,
      account,
      ...(region === undefined ? {} : { region }),
      ...(input.zone === undefined || region === undefined ? {} : { zone: input.zone }),
    },
    parentId: null,
    ...(input.placement === undefined ? {} : { placement: input.placement }),
    state: stateOf(input),
    ...(stateRaw === undefined ? {} : { stateRaw }),
    tags,
    ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
    ...(network === undefined ? {} : { network }),
    exposure: input.exposure ?? 'unknown',
    ...(input.size === undefined ? {} : { size: input.size }),
    raw: raw.raw,
    rawHash: await rawHash(raw.raw),
    provenance: { source: 'aws-sdk' as const, observedAt: ctx.observedAt },
  });
};

/** A verbatim status string that turned out to look like a secret is replaced, not kept. */
function scrubValue(value: string): string {
  return findSecretPattern(value) === undefined ? value : REDACTED_MARKER;
}
