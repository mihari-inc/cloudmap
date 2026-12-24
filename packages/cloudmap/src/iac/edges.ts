// SPDX-License-Identifier: MIT

/**
 * Second pass of an import: containment and relationships. Every edge is
 * resolved through the alias index built from the first pass, so an attribute
 * naming an ARN, a Terraform id or an address all land on the same resource.
 * Anything that does not resolve is dropped — an importer never invents a node.
 */
import type { Relationship, RelType } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import { readPath, readString, readStrings } from './attributes.js';
import {
  ATTRIBUTE_EDGE_RULES,
  CONTAINMENT_PATHS,
  EDGE_ONLY_RULES,
  NETWORK_PATHS,
  SUBNET_PATHS,
} from './inframap-rules.js';
import { referenceContainmentRule, referenceEdgeRule } from './references.js';
import type { ReferenceContainmentRule } from './references.js';
import { addressId } from './resource.js';
import type { BuildContext, Containment, ResourceDraft } from './resource.js';
import type { DeclaredReference, TfAttributes, TfInstance } from './types.js';

/** Alias → resource id, plus the address maps used to expand `depends_on` and plan references. */
export interface AliasIndex {
  readonly byAka: ReadonlyMap<string, string>;
  /** Full address (`aws_subnet.private[0]`) → resource id. */
  readonly byAddress: ReadonlyMap<string, string>;
  /** Address without the index (`aws_subnet.private`) → ids of every instance, in input order. */
  readonly byConfigAddress: ReadonlyMap<string, readonly string[]>;
}

const addAll = (map: Map<string, string>, keys: readonly string[], id: string): void => {
  for (const key of keys) if (key !== '' && !map.has(key)) map.set(key, id);
};

/** Builds the immutable lookup; the first draft claiming an alias wins, so the result is input-order stable. */
export const buildAliasIndex = (drafts: readonly ResourceDraft[]): AliasIndex => {
  const byAka = new Map<string, string>();
  const byAddress = new Map<string, string>();
  const byConfigAddress = new Map<string, string[]>();
  for (const draft of drafts) {
    addAll(byAka, [draft.nativeId, ...draft.akas], draft.id);
    byAddress.set(draft.instance.address, draft.id);
    const bucket = byConfigAddress.get(draft.instance.configAddress) ?? [];
    byConfigAddress.set(draft.instance.configAddress, [...bucket, draft.id]);
  }
  return Object.freeze({
    byAka,
    byAddress,
    byConfigAddress: new Map(Array.from(byConfigAddress, ([key, ids]) => [key, Object.freeze(ids)] as const)),
  });
};

const resolveAka = (index: AliasIndex, value: string): string | undefined => index.byAka.get(value);

const resolveFirst = (index: AliasIndex, attributes: TfAttributes, paths: readonly string[], selfId: string): string | undefined => {
  for (const path of paths) {
    for (const value of readStrings(attributes, path)) {
      const id = resolveAka(index, value);
      if (id !== undefined && id !== selfId) return id;
    }
  }
  return undefined;
};

/**
 * Parent and placement of one draft; `parentId` is `null` when nothing
 * resolves. The draft's own attributes always win: `hint` only fills in what
 * they leave empty, which on a plan is everything a create has not computed yet.
 */
export const containmentOf = (draft: ResourceDraft, index: AliasIndex, hint: ContainmentHint = {}): Containment => {
  const parentId = resolveFirst(index, draft.attributes, CONTAINMENT_PATHS, draft.id) ?? hint.parentId ?? null;
  const networkId = resolveFirst(index, draft.attributes, NETWORK_PATHS, draft.id) ?? hint.networkId;
  const subnetId = resolveFirst(index, draft.attributes, SUBNET_PATHS, draft.id) ?? hint.subnetId;
  const zone = readString(draft.attributes, 'availability_zone');
  const placement = {
    ...(networkId === undefined ? {} : { networkId }),
    ...(subnetId === undefined ? {} : { subnetId }),
    ...(zone === undefined ? {} : { zone }),
  };
  return { parentId, ...(Object.keys(placement).length === 0 ? {} : { placement }) };
};

const makeEdge = (ctx: BuildContext, type: RelType, from: string, to: string, attrs?: Relationship['attrs']): Relationship => ({
  key: relationshipKey(type, from, to),
  type,
  from,
  to,
  confidence: 'declared',
  source: ctx.source,
  ...(attrs === undefined || Object.keys(attrs).length === 0 ? {} : { attrs }),
});

/** Edges a node resource declares through its own attributes. */
export const attributeEdges = (draft: ResourceDraft, index: AliasIndex, ctx: BuildContext): readonly Relationship[] =>
  ATTRIBUTE_EDGE_RULES.flatMap((rule) =>
    readStrings(draft.attributes, rule.path).flatMap((value) => {
      const other = resolveAka(index, value);
      if (other === undefined || other === draft.id) return [];
      return [rule.reverse === true ? makeEdge(ctx, rule.relType, other, draft.id) : makeEdge(ctx, rule.relType, draft.id, other)];
    }),
  );

const MAX_PORT = 65_535;

const edgeAttrs = (attributes: TfAttributes): Relationship['attrs'] => {
  const port = readPath(attributes, 'from_port')[0] ?? readPath(attributes, 'port')[0];
  const protocol = readString(attributes, 'protocol');
  const rule = readString(attributes, 'type');
  return {
    ...(typeof port === 'number' && Number.isInteger(port) && port >= 0 && port <= MAX_PORT ? { port } : {}),
    ...(protocol === undefined ? {} : { protocol }),
    ...(rule === undefined ? {} : { rule }),
  };
};

/**
 * An edge-only instance (`aws_security_group_rule`, `aws_*_attachment`, …)
 * becomes one relationship per resolvable (from, to) pair and never a node.
 */
export const edgeOnlyEdges = (instance: TfInstance, attributes: TfAttributes, index: AliasIndex, ctx: BuildContext): readonly Relationship[] => {
  const rule = EDGE_ONLY_RULES[instance.type];
  if (rule === undefined) return [];
  const froms = rule.from.flatMap((path) => readStrings(attributes, path)).flatMap((v) => resolveAka(index, v) ?? []);
  const tos = rule.to.flatMap((path) => readStrings(attributes, path)).flatMap((v) => resolveAka(index, v) ?? []);
  const attrs = edgeAttrs(attributes);
  return froms.flatMap((from) => tos.flatMap((to) => (from === to ? [] : [makeEdge(ctx, rule.relType, from, to, attrs)])));
};

/**
 * Ids an address refers to. A full address matches one instance; a bare
 * configuration address (`aws_subnet.private`) matches every instance of the
 * resource, preferring the one carrying the same `count`/`for_each` key as the
 * referring instance.
 */
export const resolveAddress = (index: AliasIndex, address: string, indexKey: string | number | null): readonly string[] => {
  const exact = index.byAddress.get(address);
  if (exact !== undefined) return [exact];
  const siblings = index.byConfigAddress.get(address);
  if (siblings === undefined) return [];
  if (indexKey === null) return siblings;
  const paired = index.byAddress.get(typeof indexKey === 'number' ? `${address}[${indexKey}]` : `${address}["${indexKey}"]`);
  return paired === undefined ? siblings : [paired];
};

/** A reference written in the document (`aws_vpc.main.id`) trimmed back to a known address. */
export const referencedAddress = (index: AliasIndex, reference: string): string | undefined => {
  // An exact hit first: a Terraform address always has a dot, but a
  // CloudFormation logical id and a Pulumi URN do not, and the trimming loop
  // below never looks at a single-segment reference.
  if (index.byAddress.has(reference) || index.byConfigAddress.has(reference)) return reference;
  const segments = reference.split('.');
  for (let end = segments.length; end > 1; end -= 1) {
    const candidate = segments.slice(0, end).join('.');
    if (index.byAddress.has(candidate) || index.byConfigAddress.has(candidate)) return candidate;
  }
  return undefined;
};

/** `depends_on` edges from the addresses a document lists, expanded over `count`/`for_each` instances. */
export const addressEdges = (
  fromId: string,
  indexKey: string | number | null,
  addresses: readonly string[],
  index: AliasIndex,
  ctx: BuildContext,
): readonly Relationship[] =>
  addresses.flatMap((address) => {
    const target = referencedAddress(index, address);
    if (target === undefined) return [];
    return resolveAddress(index, target, indexKey).flatMap((to) => (to === fromId ? [] : [makeEdge(ctx, 'depends_on', fromId, to)]));
  });

/** The `tf:<address>` aka of an instance, for callers that need it without the draft. */
export const instanceAka = (instance: TfInstance): string => addressId(instance.address);

/** One configuration reference resolved onto engine ids, keeping the expression it was written in. */
export interface ReferenceTarget {
  /** Expression the reference was read from (`vpc_security_group_ids`). */
  readonly attribute: string;
  readonly fromId: string;
  readonly toIds: readonly string[];
}

/** Resolves one configuration reference of `fromId`; `undefined` when it names nothing this document holds. */
export const resolveReference = (
  fromId: string,
  indexKey: string | number | null,
  reference: DeclaredReference,
  index: AliasIndex,
): ReferenceTarget | undefined => {
  const address = referencedAddress(index, reference.to);
  if (address === undefined) return undefined;
  const toIds = resolveAddress(index, address, indexKey).filter((to) => to !== fromId);
  return toIds.length === 0 ? undefined : { attribute: reference.attribute, fromId, toIds };
};

/**
 * Edges one resolved reference declares. The expression decides the type: a
 * rule of `ATTRIBUTE_EDGE_RULES` gives its own relationship, a containment
 * attribute gives none — {@link referenceContainments} draws it as a parent —
 * and an attribute no table names stays the generic `depends_on`.
 */
export const referenceEdges = (target: ReferenceTarget, ctx: BuildContext): readonly Relationship[] => {
  if (referenceContainmentRule(target.attribute) !== undefined) return [];
  const rule = referenceEdgeRule(target.attribute);
  if (rule === undefined) return target.toIds.map((to) => makeEdge(ctx, 'depends_on', target.fromId, to));
  return target.toIds.map((to) => (rule.reverse ? makeEdge(ctx, rule.relType, to, target.fromId) : makeEdge(ctx, rule.relType, target.fromId, to)));
};

/** Containment a document's references imply, for the instances whose own attributes name nothing. */
export interface ContainmentHint {
  readonly parentId?: string;
  readonly networkId?: string;
  readonly subnetId?: string;
}

interface RankedHint {
  readonly hint: ContainmentHint;
  /** Rank of the containment path that supplied `hint.parentId`; `Infinity` while there is none. */
  readonly parentRank: number;
}

const EMPTY_HINT: RankedHint = Object.freeze({ hint: Object.freeze({}), parentRank: Number.POSITIVE_INFINITY });

/** Folds one containment reference into the hint of its resource; the earliest containment path wins the parent. */
const withHint = (current: RankedHint, rule: ReferenceContainmentRule, to: string): RankedHint => ({
  hint: {
    ...current.hint,
    ...(rule.rank < current.parentRank ? { parentId: to } : {}),
    ...(rule.network && current.hint.networkId === undefined ? { networkId: to } : {}),
    ...(rule.subnet && current.hint.subnetId === undefined ? { subnetId: to } : {}),
  },
  parentRank: Math.min(current.parentRank, rule.rank),
});

/**
 * Resource id → the containment its own configuration references declare.
 * A reference is only followed when it resolves to exactly one instance: a bare
 * address covering several `count` siblings says which resource a child belongs
 * to but not which instance, and a guess there would draw the wrong box.
 */
export const referenceContainments = (targets: readonly ReferenceTarget[]): ReadonlyMap<string, ContainmentHint> => {
  const hints = new Map<string, RankedHint>();
  for (const target of targets) {
    const rule = referenceContainmentRule(target.attribute);
    const to = target.toIds.length === 1 ? target.toIds[0] : undefined;
    if (rule === undefined || to === undefined) continue;
    hints.set(target.fromId, withHint(hints.get(target.fromId) ?? EMPTY_HINT, rule, to));
  }
  return new Map(Array.from(hints, ([id, ranked]) => [id, ranked.hint] as const));
};
