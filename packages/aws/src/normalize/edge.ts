// SPDX-License-Identifier: MIT

/** Relationship construction; every edge this provider emits is built here. */
import { relationshipKey } from '@mihari/cloudmap';
import type { Confidence, RelType, Relationship } from '@mihari/cloudmap';

/**
 * Optional attributes of an edge. Structurally the engine's
 * `RelationshipAttrsSchema`, restated here so the package does not take a direct
 * dependency on zod for one type.
 */
export interface EdgeAttrs {
  readonly port?: number | undefined;
  readonly protocol?: string | undefined;
  readonly path?: string | undefined;
  readonly rule?: string | undefined;
}

/** Options of {@link edge}. */
export interface EdgeOptions {
  /** Defaults to `authoritative`; the env-variable heuristic uses `inferred`. */
  readonly confidence?: Confidence | undefined;
  readonly attrs?: EdgeAttrs | undefined;
}

const definedAttrs = (attrs: EdgeAttrs | undefined): EdgeAttrs | undefined => {
  if (attrs === undefined) return undefined;
  const entries = Object.entries(attrs).filter(([, value]) => value !== undefined);
  return entries.length === 0 ? undefined : (Object.fromEntries(entries) as EdgeAttrs);
};

/**
 * Builds one edge.
 *
 * @param type - relationship type; `contains` means `from` is the container.
 * @param from - engine id of the source.
 * @param to - engine id of the target.
 * @param options - confidence and attributes.
 * @returns a frozen {@link Relationship} whose `key` matches the model's recipe.
 */
export const edge = (type: RelType, from: string, to: string, options: EdgeOptions = {}): Relationship => {
  const attrs = definedAttrs(options.attrs);
  return Object.freeze({
    key: relationshipKey(type, from, to),
    type,
    from,
    to,
    confidence: options.confidence ?? 'authoritative',
    source: 'aws-sdk' as const,
    ...(attrs === undefined ? {} : { attrs }),
  });
};

/** Drops duplicate keys (first wins) and sorts by key, so a batch is deterministic. */
export const dedupeEdges = (edges: readonly Relationship[]): readonly Relationship[] => {
  const seen = new Map<string, Relationship>();
  for (const item of edges) if (!seen.has(item.key)) seen.set(item.key, item);
  return Object.freeze([...seen.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
};
