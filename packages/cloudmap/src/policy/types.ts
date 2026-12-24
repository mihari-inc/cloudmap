// SPDX-License-Identifier: MIT

/**
 * Shapes of the least-privilege policies the engine ships.
 *
 * The engine owns the *text* of these policies so that `cloudmap policy <cloud>`
 * works with no provider package installed; a provider package re-exports the
 * matching entry from its own `policy()` implementation rather than restating it.
 */

/** Cloud a shipped policy applies to. */
export type PolicyProvider = 'aws' | 'azure' | 'gcp' | 'k8s';

/** Serialisation of a shipped policy. */
export type PolicyFormat = 'iam-json' | 'role-json' | 'gcp-roles' | 'rbac-yaml';

/** A single statement of an AWS IAM policy document. */
export interface AwsPolicyStatement {
  /** Stable statement identifier; every shipped statement has one. */
  readonly Sid: string;
  /** Always `Allow`: the shipped policy never relies on an explicit deny. */
  readonly Effect: 'Allow' | 'Deny';
  /** One action, or the enumerated list of actions. Never a wildcard. */
  readonly Action: string | readonly string[];
  /** One resource ARN or variable, or the enumerated list of them. */
  readonly Resource: string | readonly string[];
}

/** An AWS IAM policy document (`2012-10-17` grammar). */
export interface AwsPolicyDocument {
  /** IAM policy language version. */
  readonly Version: string;
  /** The statements, in the published order. */
  readonly Statement: readonly AwsPolicyStatement[];
}

/** One rule of a Kubernetes `ClusterRole` or `Role`. */
export interface RbacRule {
  /** API groups the rule applies to; `''` is the core group. */
  readonly apiGroups: readonly string[];
  /** Plural resource names the rule applies to. */
  readonly resources: readonly string[];
  /** Verbs granted by the rule. */
  readonly verbs: readonly string[];
  /** Object names the rule is pinned to; empty when the rule is not pinned. */
  readonly resourceNames: readonly string[];
}

/** A Kubernetes RBAC document, as parsed from the shipped YAML. */
export interface RbacDocument {
  /** Always `rbac.authorization.k8s.io/v1`. */
  readonly apiVersion: string;
  /** `ClusterRole` (cluster-scoped) or `Role` (namespaced). */
  readonly kind: 'ClusterRole' | 'Role';
  /** `metadata.name`. */
  readonly name: string;
  /** `metadata.namespace`, or `null` for a cluster-scoped document. */
  readonly namespace: string | null;
  /** The rules, in file order. */
  readonly rules: readonly RbacRule[];
}

/** One entry of the shipped policy catalogue. */
export interface PolicyEntry {
  /** Cloud the entry applies to. */
  readonly provider: PolicyProvider;
  /** Serialisation of {@link PolicyEntry.text}. */
  readonly format: PolicyFormat;
  /** Suggested file name when the operator saves the printed text. */
  readonly filename: string;
  /** The policy text itself, exactly as it is shipped. Always newline-terminated. */
  readonly text: string;
}

/** A {@link PolicyEntry} together with the result of validating it. */
export interface CheckedPolicyEntry extends PolicyEntry {
  /** Human-readable guard-rail violations; empty for a policy that passes. */
  readonly violations: readonly string[];
}
