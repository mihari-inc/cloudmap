// SPDX-License-Identifier: MIT

/**
 * Guard rails the shipped policies must satisfy, and that a caller can run over
 * a policy an operator edited before handing it to a provider package.
 *
 * The checks are deliberately blunt and mechanical — they encode the promises
 * the package makes in writing (no wildcard action, no IAM beyond the
 * self-check trio, no Kubernetes verb on `secrets`/`configmaps`), so that an
 * edit that breaks a promise fails a test instead of shipping.
 */
import { CloudmapError } from '../errors.js';
import { AWS_SELF_CHECK_SID } from './aws.js';
import type { AzureRoleDocument } from './azure.js';
import { POLICY_INVALID } from './rbac-yaml.js';
import type { AwsPolicyDocument, AwsPolicyStatement, RbacDocument, RbacRule } from './types.js';

/** The only three `iam:` actions any shipped statement may grant. */
const ALLOWED_IAM_ACTIONS: readonly string[] = [
  'iam:SimulatePrincipalPolicy',
  'iam:GetContextKeysForPrincipalPolicy',
  'iam:GetRole',
];

/** Kubernetes resources no shipped rule may name outside a `resourceNames` pin. */
const FORBIDDEN_K8S_RESOURCES: readonly string[] = ['secrets', 'configmaps'];

/** Verbs no shipped rule may grant on a Secret. */
const FORBIDDEN_SECRET_VERBS: readonly string[] = ['create', 'delete', 'deletecollection', 'list', 'watch'];

const asList = (value: string | readonly string[]): readonly string[] =>
  typeof value === 'string' ? [value] : value;

/** Checks the mandatory fields of one statement. */
const checkStatementShape = (statement: AwsPolicyStatement, index: number): readonly string[] => {
  const label = statement.Sid === undefined ? `statement ${index}` : `statement \`${statement.Sid}\``;
  return [
    typeof statement.Sid === 'string' && statement.Sid !== '' ? null : `${label} has no Sid`,
    statement.Effect === 'Allow' || statement.Effect === 'Deny' ? null : `${label} has no Effect`,
    statement.Action === undefined ? `${label} has no Action` : null,
    statement.Resource === undefined ? `${label} has no Resource` : null,
  ].filter((violation): violation is string => violation !== null);
};

/** Checks the actions of one statement: no wildcard, no unexpected `iam:` grant. */
const checkStatementActions = (statement: AwsPolicyStatement): readonly string[] => {
  const label = `statement \`${statement.Sid}\``;
  return asList(statement.Action ?? []).flatMap((action) => [
    ...(action.includes('*') ? [`${label} grants the wildcard action \`${action}\``] : []),
    ...(action.startsWith('iam:') && !ALLOWED_IAM_ACTIONS.includes(action)
      ? [`${label} grants the iam action \`${action}\``]
      : []),
  ]);
};

/** Checks that the self-check statement stays pinned to the calling principal. */
const checkSelfCheckScope = (statement: AwsPolicyStatement): readonly string[] =>
  statement.Sid === AWS_SELF_CHECK_SID && asList(statement.Resource ?? []).includes('*')
    ? [`statement \`${AWS_SELF_CHECK_SID}\` must not be granted on Resource "*"`]
    : [];

/**
 * Validates an AWS IAM policy document against the package's guard rails.
 *
 * @param document - the policy document to check.
 * @returns one human-readable message per violation; empty when the policy passes.
 */
export const validateAwsPolicy = (document: AwsPolicyDocument): readonly string[] => {
  const structural =
    document.Version === '2012-10-17' ? [] : [`unexpected policy Version \`${document.Version}\``];
  const statements = Array.isArray(document.Statement) ? document.Statement : [];
  return [
    ...structural,
    ...(statements.length === 0 ? ['the policy has no statement'] : []),
    ...statements.flatMap((statement, index) => [
      ...checkStatementShape(statement, index),
      ...checkStatementActions(statement),
      ...checkSelfCheckScope(statement),
    ]),
  ];
};

/**
 * Validates an AWS policy and raises on the first set of violations.
 *
 * @param document - the policy document to check.
 * @throws CloudmapError `E_POLICY_INVALID` listing every violation found.
 */
export const assertValidAwsPolicy = (document: AwsPolicyDocument): void => {
  const violations = validateAwsPolicy(document);
  if (violations.length > 0) {
    throw new CloudmapError(POLICY_INVALID, `${POLICY_INVALID}: ${violations.join('; ')}`);
  }
};

/** Checks one RBAC rule of one document. */
const checkRbacRule = (rule: RbacRule, document: RbacDocument): readonly string[] => {
  const label = `${document.kind} \`${document.name}\``;
  const pinned = rule.resourceNames.length > 0;
  const touchesSecrets = rule.resources.includes('secrets');
  return [
    ...rule.verbs.filter((verb) => verb === '*').map(() => `${label} grants the wildcard verb \`*\``),
    ...rule.resources
      .filter((resource) => resource === '*')
      .map(() => `${label} grants the wildcard resource \`*\``),
    ...rule.resources
      .filter((resource) => FORBIDDEN_K8S_RESOURCES.includes(resource) && !pinned)
      .map((resource) => `${label} names \`${resource}\` without a resourceNames pin`),
    ...(rule.resources.includes('configmaps')
      ? [`${label} names \`configmaps\`, which the agent never reads`]
      : []),
    ...(touchesSecrets
      ? rule.verbs
          .filter((verb) => FORBIDDEN_SECRET_VERBS.includes(verb))
          .map((verb) => `${label} grants \`${verb}\` on a Secret`)
      : []),
  ];
};

/**
 * Validates Kubernetes RBAC documents against the package's guard rails.
 *
 * @param documents - the parsed `ClusterRole`/`Role` documents.
 * @returns one human-readable message per violation; empty when they pass.
 */
export const validateK8sRbac = (documents: readonly RbacDocument[]): readonly string[] =>
  documents.flatMap((document) =>
    document.rules.flatMap((rule) => checkRbacRule(rule, document)),
  );

/**
 * Validates RBAC documents and raises on the first set of violations.
 *
 * @param documents - the parsed `ClusterRole`/`Role` documents.
 * @throws CloudmapError `E_POLICY_INVALID` listing every violation found.
 */
export const assertValidK8sRbac = (documents: readonly RbacDocument[]): void => {
  const violations = validateK8sRbac(documents);
  if (violations.length > 0) {
    throw new CloudmapError(POLICY_INVALID, `${POLICY_INVALID}: ${violations.join('; ')}`);
  }
};

/** Actions a read-only Azure role may grant: the control-plane read verb, and nothing else. */
const AZURE_READ_ACTION = /\/read$/;

/**
 * Guard rails of the shipped Azure role.
 *
 * The role is Microsoft's built-in Reader, so this does not police Microsoft —
 * it polices *us*: it fails if a future edit to `azure.json` ever widens the
 * grant past a control-plane read, and above all if it ever grows a data
 * action. `dataActions` is what separates "sees that a storage account exists"
 * from "reads the objects in it", and cloudmap must never cross that line.
 *
 * @param document - the role definition to check.
 * @returns human-readable violations; empty for a role that passes.
 */
export const validateAzureRole = (document: AzureRoleDocument): readonly string[] => {
  const violations: string[] = [];
  document.permissions.forEach((permission, index) => {
    const where = `permissions[${index}]`;
    if (permission.dataActions.length > 0) {
      violations.push(`${where} grants ${permission.dataActions.length} data plane action(s); cloudmap reads no data plane: ${permission.dataActions.join(', ')}`);
    }
    if (permission.notDataActions.length > 0) {
      violations.push(`${where} lists notDataActions, which only makes sense alongside a data plane grant`);
    }
    for (const action of permission.actions) {
      if (action === '*') {
        violations.push(`${where} grants the bare wildcard "*", which is every action in Azure, not a read`);
        continue;
      }
      if (!AZURE_READ_ACTION.test(action)) violations.push(`${where} grants "${action}", which is not a read action`);
    }
  });
  if (document.permissions.length === 0) violations.push('the role grants nothing; discovery would fail on every call');
  return violations;
};

/**
 * Asserts the shipped Azure role passes its guard rails.
 *
 * @throws CloudmapError `E_POLICY_INVALID` listing every violation.
 */
export const assertValidAzureRole = (document: AzureRoleDocument): void => {
  const violations = validateAzureRole(document);
  if (violations.length > 0) {
    throw new CloudmapError(POLICY_INVALID, `${POLICY_INVALID}: ${violations.join('; ')}`);
  }
};
