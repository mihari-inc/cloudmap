// SPDX-License-Identifier: MIT

/**
 * Resource factory of the KSM tree: one row per Kubernetes object, built the
 * way the Kubernetes provider builds its rows so the two estates converge —
 * same `type` (`v1/Pod`), same `typeKey`, same urn shape, same id whenever the
 * `metadata.uid` is known. A synthetic native id (`ksm:<typeKey>/<local>`)
 * stands in when KSM carries no uid; it never collides with a real scan and is
 * what makes the tree "degraded" rather than wrong.
 */
import { buildUrn, rawHash, resourceId } from '../model/ids.js';
import type { Resource, Scope, State } from '../model/resource.js';
import { resolveType } from '../registry/index.js';
import { scrubRaw } from '../scrub/index.js';
import type { AttrMap } from './types.js';
import { compact } from './types.js';

/** What every row of one tree shares. */
export interface KsmContext {
  readonly clusterUid: string;
  readonly observedAt: string;
}

/** One row to build. */
export interface KsmRowSpec {
  /** Verbatim `apiVersion/kind` (`v1/Pod`) or a synthetic `cm::` type. */
  readonly type: string;
  readonly nativeId: string;
  /** Provider-local identifier of the urn: `name`, `namespace/name`, `namespace/pod/container`. */
  readonly local: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly tags?: AttrMap;
  readonly zone?: string;
  readonly state: State;
  readonly stateRaw?: string;
  readonly akas?: readonly string[];
  readonly network?: NonNullable<Resource['network']>;
  readonly size?: NonNullable<Resource['size']>;
  readonly raw: unknown;
}

const SYNTHETIC_PREFIX = 'ksm:';
const PROVIDER = 'kubernetes';

/** Native id of an object KSM reports without a uid; never equal to a real `metadata.uid`. */
export const syntheticNativeId = (typeKey: string, local: string): string => `${SYNTHETIC_PREFIX}${typeKey}/${local}`;

/** What a cluster is called when its series carry no `cluster` label. */
export const UNNAMED_CLUSTER = 'kubernetes';

/** The type of the row at the root of a tree. */
export const CLUSTER_TYPE = 'cm::Cluster';

/** The uid of a cluster known by its name alone; no kube-state-metrics series carries the real one. */
export const ksmClusterUid = (name: string): string => syntheticNativeId(CLUSTER_TYPE, name);

/** Whether a native id is synthetic (the object could not be merged with a real scan). */
export const isSyntheticNativeId = (nativeId: string): boolean => nativeId.startsWith(SYNTHETIC_PREFIX);

/** The engine id of a `(type, nativeId)` pair inside the cluster. */
export const ksmResourceId = (type: string, nativeId: string, context: KsmContext): Promise<string> =>
  resourceId(PROVIDER, resolveType(PROVIDER, type).typeKey, context.clusterUid, nativeId);

const emptied = <T extends object>(value: T | undefined): T | undefined => (value === undefined || Object.keys(value).length === 0 ? undefined : value);

/** Builds one resource; `raw` is scrubbed with the per-type allowlist before it is hashed. */
export const ksmResource = async (spec: KsmRowSpec, context: KsmContext): Promise<Resource> => {
  const resolved = resolveType(PROVIDER, spec.type);
  const scrubbed = scrubRaw(spec.raw, { provider: PROVIDER, type: spec.type });
  return Object.freeze(
    compact<Resource>({
      id: await ksmResourceId(spec.type, spec.nativeId, context),
      urn: buildUrn({ provider: PROVIDER, account: context.clusterUid, type: spec.type, local: spec.local }),
      nativeId: spec.nativeId,
      akas: [...(spec.akas ?? [])],
      provider: PROVIDER,
      type: spec.type,
      kind: resolved.kind,
      category: resolved.category,
      service: resolved.service,
      name: spec.name,
      scope: compact<Scope>({ provider: PROVIDER, account: context.clusterUid, region: undefined, zone: spec.zone }),
      parentId: spec.parentId,
      placement: undefined,
      state: spec.state,
      stateRaw: spec.stateRaw,
      tags: { ...(spec.tags ?? {}) },
      createdAt: undefined,
      network: spec.network,
      exposure: 'none',
      size: emptied(spec.size),
      cost: undefined,
      raw: scrubbed.raw,
      rawHash: await rawHash(scrubbed.raw),
      provenance: { source: 'otel', observedAt: context.observedAt },
    }),
  );
};
