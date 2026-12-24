// SPDX-License-Identifier: MIT

/**
 * The least-privilege policies the engine ships.
 *
 * The engine owns this text so `cloudmap policy <cloud>` prints a policy with no
 * provider package installed. A provider package's `policy()` re-exports the
 * matching entry instead of restating it, so there is exactly one copy of each
 * policy in the repository: `aws.json`, `azure.json`, `gcp.yaml` and `k8s.yaml`,
 * next to this file.
 *
 * @example
 * ```ts
 * import { policyFor } from '@mihari/cloudmap/policy';
 *
 * process.stdout.write(policyFor('aws').text);
 * ```
 */
import { CloudmapError } from '../errors.js';
import { awsPolicyDocument } from './aws.js';
import { azureRoleDocument } from './azure.js';
import { GCP_ROLES_YAML, gcpRoles, validateGcpRoles } from './gcp.js';
import { K8S_RBAC_YAML, k8sRbacDocuments } from './k8s.js';
import { validateAwsPolicy, validateAzureRole, validateK8sRbac } from './validate.js';
import type { CheckedPolicyEntry, PolicyEntry, PolicyProvider } from './types.js';

export * from './types.js';
export * from './aws.js';
export * from './azure.js';
export * from './gcp.js';
export * from './k8s.js';
export * from './rbac-yaml.js';
export * from './validate.js';

/** Error code raised when a policy is requested for a provider the engine has none for. */
export const POLICY_UNKNOWN_PROVIDER = 'E_POLICY_UNKNOWN_PROVIDER';

/** Providers the engine ships a policy for, in printing order. */
export const POLICY_PROVIDERS: readonly PolicyProvider[] = Object.freeze(['aws', 'azure', 'gcp', 'k8s'] as const);

/**
 * `aws.json` re-serialised for printing.
 *
 * The parsed document is the single source; re-serialising it (rather than
 * embedding a second copy of the text) makes it impossible for the printed
 * policy and the policy the accessors expose to disagree.
 */
const awsText = `${JSON.stringify(awsPolicyDocument(), null, 2)}\n`;

/** `azure.json` re-serialised for printing, on the same single-source rule as `awsText`. */
const azureText = `${JSON.stringify(azureRoleDocument(), null, 2)}\n`;

/** The shipped policies, keyed by provider. Frozen: the text is shared, never edited in place. */
export const policies: Readonly<Record<PolicyProvider, PolicyEntry>> = Object.freeze({
  aws: Object.freeze({
    provider: 'aws',
    format: 'iam-json',
    filename: 'cloudmap-aws-policy.json',
    text: awsText,
  }) satisfies PolicyEntry,
  gcp: Object.freeze({
    provider: 'gcp',
    format: 'gcp-roles',
    filename: 'cloudmap-gcp-roles.yaml',
    text: GCP_ROLES_YAML,
  }) satisfies PolicyEntry,
  azure: Object.freeze({
    provider: 'azure',
    format: 'role-json',
    filename: 'cloudmap-azure-role.json',
    text: azureText,
  }) satisfies PolicyEntry,
  k8s: Object.freeze({
    provider: 'k8s',
    format: 'rbac-yaml',
    filename: 'cloudmap-k8s-rbac.yaml',
    text: K8S_RBAC_YAML,
  }) satisfies PolicyEntry,
});

/**
 * Looks the shipped policy of one provider up.
 *
 * @param provider - `aws`, `gcp` or `k8s`.
 * @returns the policy entry: its format, its suggested file name and its text.
 * @throws CloudmapError `E_POLICY_UNKNOWN_PROVIDER` when the engine ships none.
 */
export const policyFor = (provider: PolicyProvider): PolicyEntry => {
  const entry = policies[provider];
  if (entry === undefined) {
    throw new CloudmapError(
      POLICY_UNKNOWN_PROVIDER,
      `${POLICY_UNKNOWN_PROVIDER}: no shipped policy for \`${String(provider)}\``,
    );
  }
  return entry;
};

/** Runs the guard rails of one entry and returns the messages they produced. */
const violationsOf = (entry: PolicyEntry): readonly string[] => {
  if (entry.provider === 'aws') return validateAwsPolicy(awsPolicyDocument());
  if (entry.provider === 'azure') return validateAzureRole(azureRoleDocument());
  if (entry.provider === 'gcp') return validateGcpRoles(gcpRoles());
  return validateK8sRbac(k8sRbacDocuments());
};

/**
 * Every shipped policy together with the result of validating it.
 *
 * @returns one checked entry per provider, in {@link POLICY_PROVIDERS} order.
 */
export const policyTexts = (): readonly CheckedPolicyEntry[] =>
  POLICY_PROVIDERS.map((provider) => {
    const entry = policyFor(provider);
    return Object.freeze({ ...entry, violations: violationsOf(entry) });
  });
