// SPDX-License-Identifier: MIT

/**
 * What a configuration reference *means*.
 *
 * A plan document says more than "A needs B": it says which expression the
 * reference was written in. `configuration.<resource>.expressions` is keyed by
 * the attribute, so `vpc_security_group_ids -> aws_security_group.app` is the
 * same fact the state path reads out of the attributes of an applied resource —
 * and it is available on a plan whose values are still unknown, where the
 * attributes carry nothing at all.
 *
 * This module is the lookup that turns such an attribute name into the rule the
 * state path would have applied: {@link ATTRIBUTE_EDGE_RULES} for a typed edge,
 * {@link CONTAINMENT_PATHS} / {@link NETWORK_PATHS} / {@link SUBNET_PATHS} for a
 * placement. It is pure data, throws nothing, and answers `undefined` for every
 * attribute no table names — those stay the generic `depends_on`.
 */
import type { RelType } from '../model/relationship.js';
import { ATTRIBUTE_EDGE_RULES, CONTAINMENT_PATHS, NETWORK_PATHS, SUBNET_PATHS } from './inframap-rules.js';

/**
 * An `expressions` key is always a top-level attribute name: Terraform nests a
 * block's references *inside* the value of its own key, so `vpc_config` is what
 * the document writes and `vpc_config[].security_group_ids` can never be
 * matched by name. Matching such a rule on its first segment would give every
 * reference of the block the type of one of its members, so those rules are
 * dropped from the reference tables rather than approximated.
 */
const isTopLevel = (path: string): boolean => !path.includes('[');

/** How a reference written in one expression is drawn. */
export interface ReferenceEdgeRule {
  readonly relType: RelType;
  /** `true` when the referenced resource is the source and the referring one the target (`load_balancer_arn`). */
  readonly reverse: boolean;
}

const EDGE_RULES: ReadonlyMap<string, ReferenceEdgeRule> = new Map(
  ATTRIBUTE_EDGE_RULES.filter((rule) => isTopLevel(rule.path))
    .map((rule) => [rule.path, Object.freeze({ relType: rule.relType, reverse: rule.reverse === true })] as const)
    .reverse(),
);

/**
 * The relationship a reference written in `attribute` declares, or `undefined`
 * when no rule names that attribute. The first matching rule of
 * {@link ATTRIBUTE_EDGE_RULES} wins, as it does on the state path.
 */
export const referenceEdgeRule = (attribute: string): ReferenceEdgeRule | undefined => EDGE_RULES.get(attribute);

/** The placement a reference written in a containment attribute declares. */
export interface ReferenceContainmentRule {
  /** Position in {@link CONTAINMENT_PATHS}: the lowest rank of a resource's references names its parent. */
  readonly rank: number;
  /** The attribute also names the network the resource sits in. */
  readonly network: boolean;
  /** The attribute also names its subnet. */
  readonly subnet: boolean;
}

const NETWORK_ATTRIBUTES: ReadonlySet<string> = new Set(NETWORK_PATHS.filter(isTopLevel));
const SUBNET_ATTRIBUTES: ReadonlySet<string> = new Set(SUBNET_PATHS.filter(isTopLevel));

const CONTAINMENT_RULES: ReadonlyMap<string, ReferenceContainmentRule> = new Map(
  CONTAINMENT_PATHS.flatMap((path, rank) =>
    isTopLevel(path)
      ? [[path, Object.freeze({ rank, network: NETWORK_ATTRIBUTES.has(path), subnet: SUBNET_ATTRIBUTES.has(path) })] as const]
      : [],
  ),
);

/**
 * The containment a reference written in `attribute` declares, or `undefined`
 * when the attribute names no parent. A containment reference never becomes an
 * edge: the containment pass draws it, exactly as it does for an applied
 * resource whose `subnet_id` is known.
 */
export const referenceContainmentRule = (attribute: string): ReferenceContainmentRule | undefined => CONTAINMENT_RULES.get(attribute);
