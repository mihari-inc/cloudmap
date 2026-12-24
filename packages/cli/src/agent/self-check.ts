// SPDX-License-Identifier: MIT

/**
 * The start-up self-check: the agent refuses to run with credentials that can
 * do more than read an inventory.
 *
 * Discovery runs on the customer's own credentials, so the only thing standing
 * between "read-only inventory agent" and "process holding production write
 * access" is what that identity was granted. Both clouds can be asked: Kubernetes
 * answers a `SelfSubjectRulesReview` (a read of one's own permissions that
 * creates no object), AWS answers `iam:SimulatePrincipalPolicy` over the
 * published deny-list. This module is the **decision**, kept pure so it is
 * tested against recorded answers; obtaining those answers is the provider
 * adapter's job.
 *
 * It is a guard-rail, never an audit: on AWS only broad grants and grants on the
 * resources discovery has already seen are visible to the simulator, and the
 * printed line says so.
 */
import type { Coverage, ProviderId } from '@mihari/cloudmap';
import { K8S_EXCLUDED_RESOURCES, K8S_KEY_SECRET_VERBS } from '@mihari/cloudmap/policy';

import { authError } from '../errors.js';
import type { CliError } from '../errors.js';

/** The self-check refused the credentials it was given. */
export const E_SELF_CHECK_REFUSED = 'E_SELF_CHECK_REFUSED';

/** Flag that turns a refusal into a recorded warning. */
export const ACCEPT_FLAG = '--i-accept-excess-permissions';

/** How the check treats one finding. */
export type SelfCheckClass = 'refuse' | 'warn' | 'unavailable';

/** One thing the check found. `subject` is the permission, never a credential. */
export interface SelfCheckFinding {
  readonly class: SelfCheckClass;
  readonly subject: string;
  readonly detail: string;
}

/** The outcome of one self-check. */
export interface SelfCheckReport {
  readonly provider: ProviderId;
  readonly findings: readonly SelfCheckFinding[];
  /** `true` when at least one finding is refuse-class. */
  readonly refused: boolean;
  /** What the check could actually see, printed verbatim so nobody reads it as an audit. */
  readonly checked: string;
}

/** Verbs the agent never needs. `*` covers them all, which is why it is one of them. */
export const K8S_WRITE_VERBS: readonly string[] = Object.freeze([
  '*',
  'create',
  'update',
  'patch',
  'delete',
  'deletecollection',
  'impersonate',
  'escalate',
  'bind',
]);

/** Verbs the namespaced Role may grant on the agent's own key Secret. */
export const KEY_SECRET_VERBS: readonly string[] = K8S_KEY_SECRET_VERBS;

/**
 * Reviews of itself an account may `create` although they are writes: they
 * create no object. `system:basic-user` grants the three to every authenticated
 * account (`selfsubjectreviews` became generally available with Kubernetes
 * 1.28), so a ServiceAccount always reports them, whatever its own roles say.
 * Each is named with its API group: a resource of the same name elsewhere is
 * not one of them.
 */
export const K8S_SELF_REVIEWS: readonly string[] = Object.freeze([
  'authorization.k8s.io/selfsubjectrulesreviews',
  'authorization.k8s.io/selfsubjectaccessreviews',
  'authentication.k8s.io/selfsubjectreviews',
]);

/** Simulated actions that stop the agent when the principal is allowed to perform them. */
export const AWS_REFUSE_ACTIONS: readonly string[] = Object.freeze([
  'ec2:RunInstances',
  'ec2:TerminateInstances',
  'ec2:AuthorizeSecurityGroupIngress',
  'iam:CreateAccessKey',
  'iam:PassRole',
  'iam:AttachRolePolicy',
  's3:PutObject',
  's3:DeleteObject',
  'lambda:UpdateFunctionCode',
  's3:GetObject',
  'dynamodb:GetItem',
  'dynamodb:Scan',
  'sqs:ReceiveMessage',
  'secretsmanager:GetSecretValue',
  'ssm:GetParameter',
  'logs:GetLogEvents',
  'lambda:GetFunction',
]);

/** Simulated actions that are reported and never stop the agent. */
export const AWS_WARN_ACTIONS: readonly string[] = Object.freeze(['kms:Decrypt', 'sts:AssumeRole']);

/** `ActionNames` of both simulation passes, in the published order. */
export const SIMULATED_ACTIONS: readonly string[] = Object.freeze([...AWS_REFUSE_ACTIONS, ...AWS_WARN_ACTIONS]);

/**
 * What the AWS check can see when only the broad pass ran.
 *
 * 05-TECH-DOC §12.2 is explicit that call (1), with `ResourceArns = ["*"]`,
 * detects broad grants only: a role holding `s3:PutObject` on one bucket or
 * `iam:PassRole` on one role returns `implicitDeny` for `*` and passes
 * unnoticed. Saying "and discovered-resource grants" before call (2) exists
 * would claim coverage the check does not have, which is the one thing §12.2
 * was written to prevent.
 */
export const AWS_CHECK_SCOPE = 'checked broad grants only (ResourceArns=*); grants scoped to individual resources are not visible';

/** What the AWS check can see once the second, discovered-ARN pass has run too. */
export const AWS_CHECK_SCOPE_DISCOVERED = 'checked broad and discovered-resource grants only';
/** What the Kubernetes check sees: everything the API server would allow this ServiceAccount. */
export const K8S_CHECK_SCOPE = 'checked every rule the API server reports for this ServiceAccount';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const stringsAt = (source: Record<string, unknown>, key: string): readonly string[] => {
  const value = source[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
};

const report = (provider: ProviderId, findings: readonly SelfCheckFinding[], checked: string): SelfCheckReport => ({
  provider,
  findings,
  refused: findings.some((finding) => finding.class === 'refuse'),
  checked,
});

/** One (apiGroup, resource) pair of a review rule, with the verbs granted on it. */
interface Grant {
  readonly group: string;
  readonly resource: string;
  readonly verbs: readonly string[];
  readonly names: readonly string[];
}

const grantsOf = (rule: Record<string, unknown>): readonly Grant[] => {
  const verbs = stringsAt(rule, 'verbs');
  const names = stringsAt(rule, 'resourceNames');
  const groups = stringsAt(rule, 'apiGroups');
  return stringsAt(rule, 'resources').flatMap((resource) =>
    (groups.length === 0 ? [''] : groups).map((group) => ({ group, resource, verbs, names })),
  );
};

const subjectOf = (grant: Grant): string => (grant.group === '' ? grant.resource : `${grant.group}/${grant.resource}`);

/** A review the agent legitimately creates: it returns its own permissions and stores nothing. */
const isSelfReview = (grant: Grant): boolean =>
  K8S_SELF_REVIEWS.includes(subjectOf(grant)) && grant.verbs.every((verb) => verb === 'create');

/** The one write grant the agent needs: its own key Secret, pinned by name. */
const isOwnKeySecret = (grant: Grant): boolean =>
  grant.resource === 'secrets' && grant.names.length > 0 && grant.verbs.every((verb) => KEY_SECRET_VERBS.includes(verb));

const findingForGrant = (grant: Grant): SelfCheckFinding | undefined => {
  if (isSelfReview(grant) || isOwnKeySecret(grant)) return undefined;
  const writes = grant.verbs.filter((verb) => K8S_WRITE_VERBS.includes(verb));
  if (writes.length > 0) {
    return { class: 'refuse', subject: subjectOf(grant), detail: `may ${writes.join(', ')} ${subjectOf(grant)}; the inventory agent only ever reads` };
  }
  if (K8S_EXCLUDED_RESOURCES.includes(grant.resource)) {
    return { class: 'warn', subject: subjectOf(grant), detail: `may read ${subjectOf(grant)}, which this agent never lists or watches` };
  }
  return undefined;
};

const reviewStatus = (review: unknown): Record<string, unknown> => {
  if (!isRecord(review)) return {};
  const status = review.status;
  return isRecord(status) ? status : review;
};

/**
 * Decides on a Kubernetes `SelfSubjectRulesReview`.
 *
 * @param review - the review object, or its `status` alone.
 * @returns the report; refuse-class as soon as one rule grants a write verb
 *   beyond `get/update/patch` on the agent's own, name-pinned key Secret.
 */
export const kubeRulesReport = (review: unknown): SelfCheckReport => {
  const status = reviewStatus(review);
  const rules = Array.isArray(status.resourceRules) ? status.resourceRules.filter(isRecord) : [];
  const findings = rules.flatMap(grantsOf).map(findingForGrant).filter((finding): finding is SelfCheckFinding => finding !== undefined);
  const incomplete =
    status.incomplete === true
      ? [{ class: 'warn' as const, subject: 'review', detail: 'the API server reported the rule list as incomplete; this check saw only part of it' }]
      : [];
  return report('kubernetes', [...findings, ...incomplete], K8S_CHECK_SCOPE);
};

/** Options of {@link awsSimulationReport}. */
export interface AwsSimulationOptions {
  /** `true` when the agent was started with `--role-arn`: the hop is intentional. */
  readonly roleHop?: boolean;
  /**
   * `true` when the answer includes the second pass of §12.2 — the same actions
   * re-simulated against ARNs discovered in the bootstrap pass. It only widens
   * the sentence the report prints about itself; the decision rules are the same.
   */
  readonly discoveredResources?: boolean;
}

interface Decision {
  readonly action: string;
  readonly decision: string;
  readonly resource: string;
}

const decisionsOf = (result: unknown): readonly Decision[] => {
  const source = isRecord(result) && Array.isArray(result.EvaluationResults) ? result.EvaluationResults : Array.isArray(result) ? result : [];
  return source.filter(isRecord).map((entry) => ({
    action: typeof entry.EvalActionName === 'string' ? entry.EvalActionName : '',
    decision: typeof entry.EvalDecision === 'string' ? entry.EvalDecision : '',
    resource: typeof entry.EvalResourceName === 'string' ? entry.EvalResourceName : '*',
  }));
};

const findingForDecision = (entry: Decision, options: AwsSimulationOptions): SelfCheckFinding | undefined => {
  if (entry.decision !== 'allowed') return undefined;
  if (entry.action === 'sts:AssumeRole' && options.roleHop === true) return undefined;
  const detail = `allowed on ${entry.resource}`;
  if (AWS_REFUSE_ACTIONS.includes(entry.action)) {
    return { class: 'refuse', subject: entry.action, detail: `${detail}; an inventory role must not hold it` };
  }
  if (AWS_WARN_ACTIONS.includes(entry.action)) return { class: 'warn', subject: entry.action, detail };
  return undefined;
};

/**
 * Decides on an `iam:SimulatePrincipalPolicy` answer.
 *
 * @param result - the simulation response, or its `EvaluationResults` array.
 * @param options - whether an intentional role hop is in play.
 * @returns the report; refuse-class on any allowed refuse-class action.
 */
export const awsSimulationReport = (result: unknown, options: AwsSimulationOptions = {}): SelfCheckReport =>
  report(
    'aws',
    decisionsOf(result)
      .map((entry) => findingForDecision(entry, options))
      .filter((finding): finding is SelfCheckFinding => finding !== undefined),
    options.discoveredResources === true ? AWS_CHECK_SCOPE_DISCOVERED : AWS_CHECK_SCOPE,
  );

/** Options of {@link unavailableReport}. */
export interface UnavailableOptions {
  /** `true` where a dedicated role is expected, so "cannot check" is itself a refusal. */
  readonly required?: boolean;
}

/**
 * The report for a check that could not run.
 *
 * @param provider - the cloud the check would have run against.
 * @param reason - why it could not run; never a credential.
 * @param options - whether the check was mandatory in this mode.
 * @returns a degraded report, or a refusal when the check was required.
 */
export const unavailableReport = (provider: ProviderId, reason: string, options: UnavailableOptions = {}): SelfCheckReport => {
  const required = options.required === true;
  const detail = required
    ? `${reason}; add the CloudmapSelfCheck statement from "cloudmap policy aws" — this mode expects a dedicated role`
    : `${reason}; continuing without it`;
  return report(provider, [{ class: required ? 'refuse' : 'unavailable', subject: 'self-check', detail }], 'not run');
};

/** Options of {@link assertSelfCheck} and {@link selfCheckCoverage}. */
export interface SelfCheckOptions {
  /** `true` when the operator passed {@link ACCEPT_FLAG}. */
  readonly accepted?: boolean;
}

const refusalMessage = (report_: SelfCheckReport): string => {
  const refusals = report_.findings.filter((finding) => finding.class === 'refuse');
  const lines = refusals.map((finding) => `  ${finding.subject}: ${finding.detail}`);
  return [
    `self-check refused these ${report_.provider} credentials: they carry permissions an inventory agent does not need.`,
    ...lines,
    `Grant the least-privilege policy printed by "cloudmap policy ${report_.provider === 'kubernetes' ? 'k8s' : report_.provider}", or re-run with ${ACCEPT_FLAG}.`,
  ].join('\n');
};

/**
 * Stops a run whose credentials failed the check.
 *
 * @param report_ - the report to act on.
 * @param options - whether the operator accepted the excess explicitly.
 * @throws CliError `E_SELF_CHECK_REFUSED` with exit code 4.
 */
export const assertSelfCheck = (report_: SelfCheckReport, options: SelfCheckOptions): void => {
  if (!report_.refused || options.accepted === true) return;
  const error: CliError = authError(E_SELF_CHECK_REFUSED, refusalMessage(report_));
  throw error;
};

/**
 * The `coverage[]` rows a report contributes, so the map carries what the check saw.
 *
 * @param report_ - the report.
 * @param options - whether the operator accepted the excess explicitly.
 * @returns one row per finding; none for a clean check.
 */
export const selfCheckCoverage = (report_: SelfCheckReport, options: SelfCheckOptions): readonly Coverage[] =>
  report_.findings.map((finding) => ({
    provider: report_.provider,
    service: 'self-check',
    status: 'unsupported' as const,
    error: `${finding.class}${finding.class === 'refuse' && options.accepted === true ? ` (accepted with ${ACCEPT_FLAG})` : ''}: ${finding.subject} — ${finding.detail}`,
  }));

/** One line per finding for the operator, plus the honest scope of the check. */
export const describeSelfCheck = (report_: SelfCheckReport): readonly string[] => [
  ...report_.findings.map((finding) => `self-check ${finding.class}: ${finding.subject} — ${finding.detail}`),
  `self-check: ${report_.findings.length === 0 ? 'no excess permission found' : `${String(report_.findings.length)} finding(s)`} (${report_.checked})`,
];
