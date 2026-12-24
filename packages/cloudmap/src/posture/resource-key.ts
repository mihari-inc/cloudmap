// SPDX-License-Identifier: MIT

/**
 * From "what the scanner calls a resource" to "the box the map draws".
 *
 * A posture finding that cannot be attached to a resource is a row in a list; a posture
 * finding that carries the engine id of the resource is a red dot ON THE DATABASE, next to
 * the subnet it sits in and the load balancer that reaches it. That difference is this
 * file, and it is why `resourceKey` resolves against the ids the snapshot already uses
 * instead of inventing a key of its own.
 *
 * TWO RULES MAKE IT SAFE:
 *  - AN ALIAS CLAIMED BY TWO RESOURCES RESOLVES TO NEITHER. Attaching a finding to the
 *    wrong box is worse than leaving it unattached: one is a missing link the operator can
 *    see, the other is a lie they cannot.
 *  - AN UNRESOLVED FINDING IS STILL A FINDING. It keeps the provider-native id (an ARN is a
 *    perfectly stable key) and is marked `resolved: false`, so a resource discovery has not
 *    reached yet never costs the estate a security row.
 */
import { parseUrn, typeKeyOf } from '../model/ids.js';
import type { ProviderId, Resource } from '../model/resource.js';
import type { OcsfResource } from './ocsf.js';

/** Separator of the composite `<typeKey>|<local>` alias; `|` appears in no provider id. */
const COMPOSITE = '|';

/** Alias → resource id, or `null` when more than one resource claims the alias. */
export type ResourceKeyIndex = ReadonlyMap<string, string | null>;

/** Just enough of a snapshot to index it; a blueprint's resources fit too. */
export interface IndexableSnapshot {
  readonly resources: readonly Resource[];
}

/** `AWS::RDS::DBInstance|orders`, `apps/Deployment|shop/web` — type plus provider-local name. */
export const compositeKey = (typeKey: string, local: string): string => `${typeKey}${COMPOSITE}${local}`;

/** Every spelling of one resource a scanner might use. */
const aliasesOf = (resource: Resource): readonly string[] => {
  const urn = parseUrn(resource.urn);
  const composite = urn === undefined ? [] : [compositeKey(typeKeyOf(urn.provider, urn.type), urn.local)];
  return [resource.id, resource.nativeId, resource.urn, ...resource.akas, ...composite].filter((alias) => alias !== '');
};

/**
 * Indexes a snapshot by every name its resources answer to.
 *
 * Each alias is registered verbatim AND lower-cased, because a scanner echoes what its
 * provider's API returned and the two disagree on case more often than they should. The
 * lower-cased form is a separate entry, so a genuine collision between two resources is
 * still detected and still refused.
 */
export const resourceKeyIndex = (snapshot: IndexableSnapshot): ResourceKeyIndex => {
  const index = new Map<string, string | null>();
  const claim = (alias: string, id: string): void => {
    const held = index.get(alias);
    if (held === undefined) index.set(alias, id);
    else if (held !== id) index.set(alias, null);
  };
  for (const resource of snapshot.resources) {
    for (const alias of aliasesOf(resource)) {
      claim(alias, resource.id);
      claim(alias.toLowerCase(), resource.id);
    }
  }
  return index;
};

/** The first candidate that names exactly one resource, or `undefined`. */
export const resolveResourceKey = (index: ResourceKeyIndex, candidates: readonly string[]): string | undefined => {
  for (const candidate of candidates) {
    if (candidate === '') continue;
    const direct = index.get(candidate);
    if (typeof direct === 'string') return direct;
    const lowered = index.get(candidate.toLowerCase());
    if (typeof lowered === 'string') return lowered;
  }
  return undefined;
};

/**
 * The names a scanner's resource could be known by, most specific first.
 *
 * Order is the whole contract: a uid (an ARN, a UUID) identifies one resource, while a bare
 * name identifies one only within its type — so the composite `<typeKey>|<name>` is tried
 * before the name alone, and the name alone last.
 */
export const candidateKeys = (resource: OcsfResource, provider: ProviderId): readonly string[] => {
  const uid = resource.uid ?? '';
  const name = resource.name ?? '';
  const type = resource.type ?? '';
  const namespace = resource.namespace ?? '';
  const typeKey = type === '' ? '' : typeKeyOf(provider, type);
  const local = namespace === '' ? name : `${namespace}/${name}`;
  return [
    uid,
    typeKey === '' || uid === '' ? '' : compositeKey(typeKey, uid),
    typeKey === '' || local === '' ? '' : compositeKey(typeKey, local),
    name,
  ].filter((candidate) => candidate !== '');
};

/** The key a finding carries when nothing in the estate matches: the provider's own id. */
export const fallbackResourceKey = (resource: OcsfResource | undefined): string => resource?.uid ?? resource?.name ?? '';
