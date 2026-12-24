// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Headlamp and KubeDiagrams (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * Relationship derivation, ported from Headlamp's `relations.tsx` and the
 * KubeDiagrams rule set and adjusted to the
 * shapes of this package's model (05-TECH-DOC.md §7.4).
 *
 * Every rule is a pure function of the pruned objects plus an index. Edges are
 * expressed on `metadata.uid` first and translated to engine ids at the end, so
 * a rule can never invent an endpoint: an edge whose end is not in the batch is
 * dropped rather than emitted with a dangling id. The result is de-duplicated
 * and sorted by key, so two runs over the same estate produce byte-identical
 * output.
 */
import { relationshipKey, typeKeyOf } from '@mihari/cloudmap';
import type { Confidence, RelType, Relationship } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import { kubeType, localNameOf, uidOf } from './api-types.js';
import { ingressBackendPort } from './facts.js';
import type { ClusterIdentity } from './identity.js';
import { idOf } from './normalize.js';
import { numberAt, recordAt, recordsAt, stringAt, stringMap } from './json.js';

/** Version-less type key of an object (`core/Pod`), or `''` when it has no type. */
const keyOf = (object: KubeObject): string => {
  const type = kubeType(object);
  return type === undefined ? '' : typeKeyOf('kubernetes', type);
};

/** Lookups every rule shares. */
export interface K8sIndex {
  /** `metadata.uid` → engine resource id. */
  readonly idByUid: ReadonlyMap<string, string>;
  /** Node name → node `metadata.uid`. */
  readonly uidByNodeName: ReadonlyMap<string, string>;
  /** `${typeKey}|${namespace}/${name}` → `metadata.uid`. */
  readonly uidByRef: ReadonlyMap<string, string>;
  /** Child `metadata.uid` → the uid of its controller owner. */
  readonly ownerByUid: ReadonlyMap<string, string>;
}

/** Key of {@link K8sIndex.uidByRef}. */
export const refKey = (typeKey: string, local: string): string => `${typeKey}|${local}`;

/**
 * Builds the index the rules run against.
 *
 * @param objects - the pruned objects of the batch.
 * @param cluster - the cluster identity, for the engine ids.
 * @returns the lookups; the objects themselves are not retained.
 */
export const buildIndex = async (objects: readonly KubeObject[], cluster: ClusterIdentity): Promise<K8sIndex> => {
  const identified = objects.flatMap((object) => {
    const uid = uidOf(object);
    const type = kubeType(object);
    return uid === undefined || type === undefined ? [] : [{ object, uid, type }];
  });
  const ids = await Promise.all(identified.map(async ({ uid, type }) => [uid, await idOf(type, uid, cluster)] as const));
  const owners = identified.flatMap(({ object, uid }) => {
    const owner = (object.metadata?.ownerReferences ?? []).find((reference) => typeof reference.uid === 'string');
    return owner?.uid === undefined ? [] : [[uid, owner.uid] as const];
  });
  return {
    idByUid: new Map(ids),
    uidByNodeName: new Map(
      identified.filter(({ type }) => type === 'v1/Node').map(({ object, uid }) => [object.metadata?.name ?? '', uid] as const),
    ),
    uidByRef: new Map(identified.map(({ object, uid }) => [refKey(keyOf(object), localNameOf(object)), uid] as const)),
    ownerByUid: new Map(owners),
  };
};

/** An edge before its ends are translated to engine ids. */
interface UidEdge {
  readonly type: RelType;
  readonly from: string;
  readonly to: string;
  readonly confidence: Confidence;
  readonly attrs?: Relationship['attrs'];
}

const edge = (type: RelType, from: string, to: string, confidence: Confidence = 'authoritative', attrs?: Relationship['attrs']): UidEdge =>
  attrs === undefined ? { type, from, to, confidence } : { type, from, to, confidence, attrs };

const namespaceOf = (object: KubeObject): string => object.metadata?.namespace ?? '';

const labelsOf = (object: KubeObject): Readonly<Record<string, string>> => stringMap(object.metadata?.labels);

const selectorMatches = (selector: Readonly<Record<string, string>>, object: KubeObject): boolean => {
  const labels = labelsOf(object);
  return Object.entries(selector).every(([key, value]) => labels[key] === value);
};

const ownerEdges = (objects: readonly KubeObject[]): UidEdge[] =>
  objects.flatMap((object) => {
    const uid = uidOf(object);
    return uid === undefined
      ? []
      : (object.metadata?.ownerReferences ?? []).flatMap((reference) =>
          typeof reference.uid === 'string' ? [edge('member_of', uid, reference.uid)] : [],
        );
  });

const podsOf = (objects: readonly KubeObject[]): readonly KubeObject[] => objects.filter((object) => kubeType(object) === 'v1/Pod');

const runsOnEdges = (objects: readonly KubeObject[], index: K8sIndex): UidEdge[] =>
  podsOf(objects).flatMap((pod) => {
    const uid = uidOf(pod);
    const node = index.uidByNodeName.get(stringAt(pod, 'spec.nodeName') ?? '');
    return uid === undefined || node === undefined ? [] : [edge('runs_on', uid, node)];
  });

const SERVICE_NAME_LABEL = 'kubernetes.io/service-name';

interface Routed {
  readonly podUids: readonly string[];
  readonly attrs: Relationship['attrs'];
}

/** Pods an EndpointSlice confirms for a service, with the port the slice reports. */
const fromSlices = (service: KubeObject, objects: readonly KubeObject[]): Routed | undefined => {
  const slices = objects.filter(
    (object) =>
      kubeType(object) === 'discovery.k8s.io/v1/EndpointSlice' &&
      namespaceOf(object) === namespaceOf(service) &&
      labelsOf(object)[SERVICE_NAME_LABEL] === service.metadata?.name,
  );
  if (slices.length === 0) return undefined;
  const port = slices.flatMap((slice) => recordsAt(slice, 'ports'))[0];
  const podUids = slices.flatMap((slice) =>
    recordsAt(slice, 'endpoints').flatMap((endpoint) => {
      const uid = stringAt(endpoint, 'targetRef.uid');
      return uid === undefined ? [] : [uid];
    }),
  );
  return { podUids, attrs: portAttrs(numberAt(port, 'port'), stringAt(port, 'protocol')) };
};

const portAttrs = (port: number | undefined, protocol: string | undefined, path?: string): Relationship['attrs'] => {
  const attrs = { ...(port === undefined ? {} : { port }), ...(protocol === undefined ? {} : { protocol }), ...(path === undefined ? {} : { path }) };
  return Object.keys(attrs).length === 0 ? undefined : attrs;
};

/** Pods a service's selector matches, with the target port of its first port. */
const fromSelector = (service: KubeObject, objects: readonly KubeObject[]): Routed | undefined => {
  const selector = stringMap(recordAt(service, 'spec.selector'));
  if (Object.keys(selector).length === 0) return undefined;
  const port = recordsAt(service, 'spec.ports')[0];
  const target = numberAt(port, 'targetPort') ?? numberAt(port, 'port');
  const podUids = podsOf(objects)
    .filter((pod) => namespaceOf(pod) === namespaceOf(service) && selectorMatches(selector, pod))
    .flatMap((pod) => (uidOf(pod) === undefined ? [] : [uidOf(pod) as string]));
  return { podUids, attrs: portAttrs(target, stringAt(port, 'protocol')) };
};

const serviceEdges = (objects: readonly KubeObject[]): { readonly edges: UidEdge[]; readonly routed: ReadonlyMap<string, readonly string[]> } => {
  const services = objects.filter((object) => kubeType(object) === 'v1/Service');
  const rows = services.flatMap((service) => {
    const uid = uidOf(service);
    const routed = fromSlices(service, objects) ?? fromSelector(service, objects);
    return uid === undefined || routed === undefined ? [] : [{ uid, routed }];
  });
  return {
    edges: rows.flatMap(({ uid, routed }) => routed.podUids.map((pod) => edge('routes_to', uid, pod, 'authoritative', routed.attrs))),
    routed: new Map(rows.map(({ uid, routed }) => [uid, routed.podUids] as const)),
  };
};

const topOwner = (uid: string, index: K8sIndex): string => {
  const owner = index.ownerByUid.get(uid);
  return owner === undefined ? uid : topOwner(owner, index);
};

const EXPOSES_RULE = 'ingress→service selector→workload';

const ingressEdges = (
  objects: readonly KubeObject[],
  index: K8sIndex,
  routed: ReadonlyMap<string, readonly string[]>,
): UidEdge[] =>
  objects
    .filter((object) => kubeType(object) === 'networking.k8s.io/v1/Ingress')
    .flatMap((ingress) => {
      const uid = uidOf(ingress);
      if (uid === undefined) return [];
      return recordsAt(ingress, 'spec.rules').flatMap((rule) =>
        recordsAt(rule, 'http.paths').flatMap((path) => {
          const name = stringAt(path, 'backend.service.name');
          const service = name === undefined ? undefined : index.uidByRef.get(refKey('core/Service', `${namespaceOf(ingress)}/${name}`));
          if (service === undefined) return [];
          const attrs = portAttrs(ingressBackendPort(path), undefined, stringAt(path, 'path'));
          const workloads = [...new Set((routed.get(service) ?? []).map((pod) => topOwner(pod, index)))];
          return [
            edge('routes_to', uid, service, 'authoritative', attrs),
            ...workloads.map((workload) => edge('exposes', uid, workload, 'inferred', { rule: EXPOSES_RULE })),
          ];
        }),
      );
    });

const volumeEdges = (objects: readonly KubeObject[], index: K8sIndex): UidEdge[] =>
  objects.flatMap((object) => {
    const uid = uidOf(object);
    if (uid === undefined) return [];
    if (kubeType(object) === 'v1/Pod') {
      return recordsAt(object, 'spec.volumes').flatMap((volume) => {
        const claim = stringAt(volume, 'persistentVolumeClaim.claimName');
        const target = claim === undefined ? undefined : index.uidByRef.get(refKey('core/PersistentVolumeClaim', `${namespaceOf(object)}/${claim}`));
        return target === undefined ? [] : [edge('attached_to', uid, target)];
      });
    }
    if (kubeType(object) === 'v1/PersistentVolumeClaim') {
      const volume = stringAt(object, 'spec.volumeName');
      const target = volume === undefined ? undefined : index.uidByRef.get(refKey('core/PersistentVolume', volume));
      return target === undefined ? [] : [edge('attached_to', uid, target)];
    }
    return [];
  });

const policyEdges = (objects: readonly KubeObject[]): UidEdge[] =>
  objects
    .filter((object) => kubeType(object) === 'networking.k8s.io/v1/NetworkPolicy')
    .flatMap((policy) => {
      const uid = uidOf(policy);
      const selector = stringMap(recordAt(policy, 'spec.podSelector.matchLabels'));
      if (uid === undefined) return [];
      return podsOf(objects)
        .filter((pod) => namespaceOf(pod) === namespaceOf(policy) && selectorMatches(selector, pod))
        .flatMap((pod) => (uidOf(pod) === undefined ? [] : [edge('secured_by', uid, uidOf(pod) as string)]));
    });

const toRelationship = (candidate: UidEdge, index: K8sIndex): Relationship[] => {
  const from = index.idByUid.get(candidate.from);
  const to = index.idByUid.get(candidate.to);
  if (from === undefined || to === undefined || from === to) return [];
  return [
    {
      key: relationshipKey(candidate.type, from, to),
      type: candidate.type,
      from,
      to,
      confidence: candidate.confidence,
      source: 'k8s-api',
      ...(candidate.attrs === undefined ? {} : { attrs: candidate.attrs }),
    },
  ];
};

/**
 * Derives every relationship of a batch.
 *
 * @param objects - the pruned objects.
 * @param index - the index built by {@link buildIndex} over the same objects.
 * @returns the edges, de-duplicated and sorted by key; the inputs are never modified.
 */
export const deriveRelationships = (objects: readonly KubeObject[], index: K8sIndex): Relationship[] => {
  const services = serviceEdges(objects);
  const candidates: readonly UidEdge[] = [
    ...ownerEdges(objects),
    ...runsOnEdges(objects, index),
    ...services.edges,
    ...ingressEdges(objects, index, services.routed),
    ...volumeEdges(objects, index),
    ...policyEdges(objects),
  ];
  const byKey = new Map(candidates.flatMap((candidate) => toRelationship(candidate, index)).map((edge) => [edge.key, edge] as const));
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
};
