// SPDX-License-Identifier: MIT

/**
 * Read-only lookup structure over a resource set, shared by `linkEntity()`
 * and other graph passes. Built once, frozen, never mutated afterwards.
 */
import type { Resource } from '../model/resource.js';

/** Immutable indexes over one resource set. Array values are sorted by resource id. */
export interface ResourceIndex {
  /** The indexed resources, in input order. */
  readonly resources: readonly Resource[];
  readonly byId: ReadonlyMap<string, Resource>;
  /** `nativeId` → ids (several resources may share one native id across providers). */
  readonly byNativeId: ReadonlyMap<string, readonly string[]>;
  /**
   * Every `akas[]` entry → ids. A `scheme://tail` aka (`containerd://<id>`,
   * `aws:///<zone>/<id>`) is also indexed by its tail so bare runtime ids match.
   */
  readonly byAka: ReadonlyMap<string, readonly string[]>;
  /** `${key}=${value}` (see {@link tagKey}) → ids. */
  readonly byTag: ReadonlyMap<string, readonly string[]>;
  /** `name` → ids. */
  readonly byName: ReadonlyMap<string, readonly string[]>;
  /**
   * The names a host answers to, in lower case → ids: the akas of an instance
   * or a Kubernetes node, the name of a node or a pod (Kubernetes makes it
   * their host name), and the first label of any of those that is a DNS name
   * (`ip-10-0-1-10` of `ip-10-0-1-10.eu-west-1.compute.internal`), which is
   * what a host calls itself without its domain. Never the display `name` of
   * an instance.
   */
  readonly byHostName: ReadonlyMap<string, readonly string[]>;
}

/** The lookup key of a tag in {@link ResourceIndex.byTag}. */
export const tagKey = (key: string, value: string): string => `${key}=${value}`;

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/(.+)$/i;

/** Tails of `scheme://tail` akas; the empty result for plain akas. */
const akaVariants = (aka: string): readonly string[] => {
  const tail = SCHEME_PATTERN.exec(aka)?.[1];
  return tail === undefined || tail === '' ? [aka] : [aka, tail];
};

/** The kinds of machine a telemetry host can be: a virtual machine, or the Kubernetes node that runs on one. */
const MACHINE_KINDS: ReadonlySet<string> = new Set(['instance', 'k8s_node']);

/** The kinds whose `name` Kubernetes gives as a host name: a node to its kubelet, a pod to its containers. */
const NAMED_HOST_KINDS: ReadonlySet<string> = new Set(['k8s_node', 'k8s_pod']);

const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;

/** A DNS name has labels; an address, a path or a `scheme:` id has none worth a lookup. */
const isDnsName = (aka: string): boolean => aka.indexOf('.') > 0 && !IPV4_PATTERN.test(aka) && !/[/:]/.test(aka);

/** The host names one name stands for, in lower case: itself, and its first label when it is a DNS name. */
const hostNames = (name: string): readonly string[] => {
  const lower = name.toLowerCase();
  return isDnsName(lower) ? [lower, lower.slice(0, lower.indexOf('.'))] : [lower];
};

/** Every name a host answers to: its akas when it is a machine, its own name when Kubernetes gave it. */
const hostNamesOf = (r: Resource): readonly string[] =>
  [...(MACHINE_KINDS.has(r.kind) ? r.akas : []), ...(NAMED_HOST_KINDS.has(r.kind) ? [r.name] : [])].flatMap(hostNames);

type Bucket = Map<string, string[]>;

/** Local accumulator helper; the map never escapes before it is frozen. */
const add = (bucket: Bucket, key: string, id: string): void => {
  const ids = bucket.get(key);
  if (ids === undefined) bucket.set(key, [id]);
  else if (!ids.includes(id)) ids.push(id);
};

const freezeBucket = (bucket: Bucket): ReadonlyMap<string, readonly string[]> =>
  new Map([...bucket.entries()].map(([key, ids]) => [key, Object.freeze([...ids].sort())]));

/** Builds the immutable index of `resources`; the input array and its objects are never modified. */
export const buildResourceIndex = (resources: readonly Resource[]): ResourceIndex => {
  const byNativeId: Bucket = new Map();
  const byAka: Bucket = new Map();
  const byTag: Bucket = new Map();
  const byName: Bucket = new Map();
  const byHostName: Bucket = new Map();
  for (const r of resources) {
    add(byNativeId, r.nativeId, r.id);
    add(byName, r.name, r.id);
    for (const aka of r.akas) for (const variant of akaVariants(aka)) add(byAka, variant, r.id);
    for (const name of hostNamesOf(r)) add(byHostName, name, r.id);
    for (const [k, v] of Object.entries(r.tags)) add(byTag, tagKey(k, v), r.id);
  }
  return Object.freeze({
    resources: Object.freeze([...resources]),
    byId: new Map(resources.map((r) => [r.id, r])),
    byNativeId: freezeBucket(byNativeId),
    byAka: freezeBucket(byAka),
    byTag: freezeBucket(byTag),
    byName: freezeBucket(byName),
    byHostName: freezeBucket(byHostName),
  });
};

/** Resources for a set of ids, in id order, skipping ids missing from the index. */
export const resourcesFor = (index: ResourceIndex, ids: readonly string[] | undefined): readonly Resource[] =>
  (ids ?? []).flatMap((id) => {
    const r = index.byId.get(id);
    return r === undefined ? [] : [r];
  });
