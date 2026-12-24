// SPDX-License-Identifier: MIT

/**
 * The least-privilege RBAC this collector needs.
 *
 * The text is not written here: the engine owns `cloudmap-k8s-rbac.yaml` so
 * that `cloudmap policy k8s` prints it with no provider package installed, and
 * a provider re-exports the entry rather than restating it (03-ARCHITECTURE.md
 * §3). What this module adds is the check that the shipped rules and the
 * watched set of `resources.ts` still agree: {@link uncoveredResources} is
 * empty exactly when every informer this package opens has a matching
 * `get/list/watch` rule, and the tests assert the converse — no verb on
 * `secrets` or `configmaps`, and no write verb anywhere except the `create` on
 * `selfsubjectrulesreviews`, which is a read of one's own permissions that
 * creates no object.
 */
import { k8sClusterRole, k8sKeySecretRole, policyFor } from '@mihari/cloudmap/policy';
import type { PolicyEntry, RbacDocument, RbacRule } from '@mihari/cloudmap/policy';

import { WATCHED_RESOURCES } from './resources.js';
import type { WatchedResource } from './resources.js';

export { K8S_CLUSTER_ROLE_NAME, K8S_EXCLUDED_RESOURCES, K8S_READ_VERBS } from '@mihari/cloudmap/policy';

/** The subject-access review the agent runs against itself at start-up; it creates no object. */
export const REVIEW_RESOURCE = 'selfsubjectrulesreviews';

/**
 * `group/resource` pairs the shipped ClusterRole grants although no informer
 * opens them — every one of them excess privilege until it is either watched or
 * dropped, and the reason it is still granted.
 *
 * The list exists so the asymmetry is asserted rather than merely true:
 * {@link uncoveredResources} proves watched ⊆ granted, and the tests prove
 * granted ⊆ watched ∪ review ∪ this set, so a *new* unwatched grant fails CI
 * instead of shipping quietly. It is a ratchet, not a permission: entries come
 * off it, never onto it.
 *
 * - `autoscaling/horizontalpodautoscalers` — reserved for the `HPA → workload`
 *   edge of 05-TECH-DOC §7.4. Not implemented: §7.3 lists the HPA as an
 *   attribute of its target rather than a node, 05 §7.4 spells the edge
 *   `depends_on` and 03-ARCHITECTURE §4 spells it `attached_to`, and guessing
 *   which is right would put the wrong edge type on the wire.
 * - `gateway.networking.k8s.io/{gateways,httproutes}` — the ClusterRole marks
 *   this rule optional ("drop it when the Gateway API CRDs are not installed");
 *   no Gateway API informer exists yet.
 */
export const GRANTED_NOT_WATCHED: readonly string[] = Object.freeze([
  'autoscaling/horizontalpodautoscalers',
  'gateway.networking.k8s.io/gateways',
  'gateway.networking.k8s.io/httproutes',
]);

/** `group/resource` of one rule entry, with the core group spelled as the empty string. */
export const grantKey = (group: string, resource: string): string => `${group}/${resource}`;

/**
 * Every `group/resource` pair the shipped ClusterRole grants a verb on.
 *
 * @returns the pairs, deduplicated, in rule order.
 */
export const grantedResources = (): readonly string[] => [
  ...new Set(clusterRole().rules.flatMap((rule) => rule.apiGroups.flatMap((group) => rule.resources.map((resource) => grantKey(group, resource))))),
];

/**
 * The read-only inventory ClusterRole.
 *
 * @returns the shipped `ClusterRole` document.
 */
export const clusterRole = (): RbacDocument => k8sClusterRole();

/**
 * The namespaced Role pinned to the agent's key Secret.
 *
 * @returns the shipped `Role` document.
 */
export const keySecretRole = (): RbacDocument => k8sKeySecretRole();

/**
 * The policy this provider prints, in the `DiscoveryProvider.policy()` shape.
 *
 * @returns the single shipped RBAC entry.
 */
export const policy = (): readonly PolicyEntry[] => [policyFor('k8s')];

const covers = (rule: RbacRule, resource: WatchedResource): boolean =>
  rule.apiGroups.includes(resource.group) && rule.resources.includes(resource.plural) && ['get', 'list', 'watch'].every((verb) => rule.verbs.includes(verb));

/**
 * The watched resources the shipped ClusterRole does not grant `get/list/watch` on.
 *
 * @param resources - the watched set to check; defaults to {@link WATCHED_RESOURCES}.
 * @returns the plural names left uncovered, in table order; empty when the two agree.
 */
export const uncoveredResources = (resources: readonly WatchedResource[] = WATCHED_RESOURCES): readonly string[] =>
  resources.filter((resource) => !clusterRole().rules.some((rule) => covers(rule, resource))).map((resource) => resource.plural);
