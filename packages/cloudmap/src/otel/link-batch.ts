// SPDX-License-Identifier: MIT

/**
 * Batch entity linking: a window of telemetry yields the same entity thousands
 * of times, and `linkEntity()` is a pure lookup, so each distinct entity is
 * resolved once and the result is keyed for the caller's cache (the key is
 * stable across processes, so a host may persist it).
 */
import { linkEntity } from '../graph/link-entity.js';
import type { ResourceIndex } from '../graph/resource-index.js';
import type { Entity, EntityLink, ExplicitLink } from '../model/entity.js';
import { canonicalJson } from '../model/ids.js';

/** One distinct entity of a batch and the resources it links to. */
export interface BatchEntityLink {
  /** {@link entityKey} of the entity: type plus canonical identifying attributes. */
  readonly key: string;
  readonly entity: Entity;
  /** Sorted by resource id; empty means "unlinked". */
  readonly links: readonly EntityLink[];
}

/**
 * The identity of an entity for de-duplication and caching: its type and its
 * identifying attributes in canonical key order. Descriptive attributes never
 * take part, so two observations of one pod with different descriptive
 * attributes share one key.
 */
export const entityKey = (entity: Entity): string => `${entity.type}|${canonicalJson(entity.identifying)}`;

/**
 * Links every distinct entity of `entities` against `index`, in first-seen
 * order. The first occurrence of a key decides which descriptive attributes
 * the rules see. Inputs are never modified.
 */
export const linkEntities = (
  entities: readonly Entity[],
  index: ResourceIndex,
  explicit: readonly ExplicitLink[] = [],
): BatchEntityLink[] => {
  const seen = new Set<string>();
  return entities.flatMap((entity) => {
    const key = entityKey(entity);
    if (seen.has(key)) return [];
    seen.add(key);
    return [Object.freeze({ key, entity, links: Object.freeze(linkEntity(entity, index, explicit)) })];
  });
};
