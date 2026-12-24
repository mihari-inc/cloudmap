// SPDX-License-Identifier: MIT

/**
 * Pruning: the first thing that happens to an object, inside the informer
 * callback, before anything is kept in bulk.
 *
 * The rules are not restated here — they are the engine's Kubernetes raw
 * allowlist (`DEFAULT_RAW_ALLOWLIST` in `@mihari/cloudmap`), a positive list
 * keyed by the version-less type key, so what a collector keeps in memory and
 * what the wire contract allows cannot drift apart. `managedFields`, every
 * annotation outside the prefix allowlist, container `args` / `command` / `env`
 * / `envFrom`, `imagePullSecrets`, secret and configMap volumes, `spec.tls`
 * secret names and StorageClass parameter *values* are all dropped by it;
 * Secrets and ConfigMaps themselves are never listed, never watched and have no
 * rule at all.
 *
 * Two deliberate departures from the shipped allowlist, both narrower than it:
 *
 * 1. `spec.volumes[].persistentVolumeClaim.claimName` is kept, because the
 *    Pod → PVC → PV edge (05-TECH-DOC.md §7.4) cannot be derived once it is
 *    gone. `volumes[].secret`, `.configMap` and `.projected` stay dropped. The
 *    field lives in the working object only: `normalize.ts` rebuilds `raw` with
 *    the unmodified shipped allowlist, so nothing outside the contract is
 *    emitted or hashed.
 * 2. `metadata.{name,namespace,uid,labels,ownerReferences,creationTimestamp}`
 *    is kept for every kind, including a kind with no rule, so an unregistered
 *    custom resource still has an identity instead of pruning to nothing.
 */
import { DEFAULT_RAW_ALLOWLIST, K8S_ANNOTATION_PREFIXES, mergeAllowlist, scrubRaw } from '@mihari/cloudmap';
import type { RawAllowlist } from '@mihari/cloudmap';

import type { KubeObject, ObjectMeta } from './api-types.js';
import { kubeType } from './api-types.js';
import { compact, isRecord, stringMap } from './json.js';

const POD_VOLUME_KEEP = ['spec.volumes[].name', 'spec.volumes[].persistentVolumeClaim.claimName'];

const withVolumes = (type: string): RawAllowlist => {
  const rule = DEFAULT_RAW_ALLOWLIST[type];
  return rule === undefined ? {} : { [type]: { ...rule, keep: [...rule.keep, ...POD_VOLUME_KEEP] } };
};

/**
 * The shipped Kubernetes allowlist plus the single PVC reference of a pod
 * volume. Exported so a test can prove the difference is exactly that.
 */
export const WORKING_ALLOWLIST: RawAllowlist = Object.freeze(mergeAllowlist(DEFAULT_RAW_ALLOWLIST, withVolumes('core/Pod')));

const METADATA_KEYS: readonly (keyof ObjectMeta)[] = ['name', 'namespace', 'uid', 'creationTimestamp'];

const keptAnnotations = (meta: ObjectMeta): Record<string, string> | undefined => {
  const kept = Object.entries(stringMap(meta.annotations)).filter(([key]) =>
    K8S_ANNOTATION_PREFIXES.some((prefix) => key.startsWith(prefix)),
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

const ownerReferences = (meta: ObjectMeta): ObjectMeta['ownerReferences'] =>
  meta.ownerReferences === undefined
    ? undefined
    : meta.ownerReferences.map((reference) =>
        compact<{ apiVersion?: string; kind?: string; name?: string; uid?: string; controller?: boolean }>({
          apiVersion: reference.apiVersion,
          kind: reference.kind,
          name: reference.name,
          uid: reference.uid,
          controller: reference.controller,
        }),
      );

/** The identity fields every kind keeps, `managedFields` and unlisted annotations excluded. */
const pruneMetadata = (meta: ObjectMeta | undefined): ObjectMeta | undefined => {
  if (meta === undefined) return undefined;
  const scalars = Object.fromEntries(METADATA_KEYS.flatMap((key) => (typeof meta[key] === 'string' ? [[key, meta[key]]] : [])));
  const labels = meta.labels === undefined ? undefined : stringMap(meta.labels);
  return compact<ObjectMeta>({
    ...scalars,
    labels,
    ownerReferences: ownerReferences(meta),
    annotations: keptAnnotations(meta),
  });
};

/**
 * Prunes one API object down to the fields the model needs.
 *
 * @param object - the object exactly as the API server returned it.
 * @returns a new object; the input is never modified.
 */
export const pruneObject = (object: KubeObject): KubeObject => {
  const type = kubeType(object);
  const scrubbed = type === undefined ? {} : scrubRaw(object, { provider: 'kubernetes', type }, { allowlist: WORKING_ALLOWLIST }).raw;
  const body = isRecord(scrubbed) ? scrubbed : {};
  return compact<KubeObject>({
    ...body,
    apiVersion: object.apiVersion,
    kind: object.kind,
    metadata: pruneMetadata(object.metadata),
  });
};
