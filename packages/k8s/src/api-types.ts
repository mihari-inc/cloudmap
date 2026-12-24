// SPDX-License-Identifier: MIT

/**
 * Structural types of the Kubernetes API objects this package reads.
 *
 * They are deliberately open (`unknown` members, an index signature) rather
 * than the generated model of a client library: the collector must survive an
 * API-server version it was not built against, and every field it actually
 * reads goes through the total accessors of `./json.js`. Nothing here is a
 * validation schema — the contract the emitted data must satisfy is the core
 * package's zod model.
 */

/** `metadata.ownerReferences[]` — the owner chain a workload is rebuilt from. */
export interface OwnerReference {
  readonly apiVersion?: string;
  readonly kind?: string;
  readonly name?: string;
  readonly uid?: string;
  readonly controller?: boolean;
  readonly [key: string]: unknown;
}

/** `metadata` of any object. `managedFields` is typed only so tests can plant one; it is never kept. */
export interface ObjectMeta {
  readonly name?: string;
  readonly namespace?: string;
  readonly uid?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>>;
  readonly ownerReferences?: readonly OwnerReference[];
  readonly creationTimestamp?: string;
  readonly resourceVersion?: string;
  readonly managedFields?: readonly unknown[];
  readonly [key: string]: unknown;
}

/** Any object returned by the Kubernetes API. */
export interface KubeObject {
  readonly apiVersion?: string;
  readonly kind?: string;
  readonly metadata?: ObjectMeta;
  readonly [key: string]: unknown;
}

/** A watch event as an informer reports it. */
export type WatchEventType = 'ADDED' | 'MODIFIED' | 'DELETED';

/** One informer callback: what happened to which object. */
export interface WatchEvent {
  readonly type: WatchEventType;
  readonly object: KubeObject;
}

/**
 * The provider-native `type` of an object: `apiVersion/kind`, verbatim
 * (`apps/v1/Deployment`, `v1/Pod`). `undefined` when the object carries
 * neither, as the items of a list do on the wire: `listAll` types them before
 * anything reads them.
 */
export const kubeType = (object: KubeObject): string | undefined =>
  typeof object.apiVersion === 'string' && object.apiVersion !== '' && typeof object.kind === 'string' && object.kind !== ''
    ? `${object.apiVersion}/${object.kind}`
    : undefined;

/** `metadata.uid`, the identity of every Kubernetes object; `undefined` when absent. */
export const uidOf = (object: KubeObject): string | undefined =>
  typeof object.metadata?.uid === 'string' && object.metadata.uid !== '' ? object.metadata.uid : undefined;

/** `<namespace>/<name>` for a namespaced object, `<name>` for a cluster-scoped one. */
export const localNameOf = (object: KubeObject): string => {
  const name = object.metadata?.name ?? '';
  const namespace = object.metadata?.namespace;
  return namespace === undefined || namespace === '' ? name : `${namespace}/${name}`;
};
