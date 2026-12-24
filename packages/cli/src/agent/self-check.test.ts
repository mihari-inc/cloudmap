// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CliError } from '../errors.js';
import { EXIT_AUTH } from '../usage.js';
import {
  AWS_CHECK_SCOPE,
  AWS_CHECK_SCOPE_DISCOVERED,
  AWS_REFUSE_ACTIONS,
  AWS_WARN_ACTIONS,
  KEY_SECRET_VERBS,
  SIMULATED_ACTIONS,
  assertSelfCheck,
  awsSimulationReport,
  kubeRulesReport,
  selfCheckCoverage,
  unavailableReport,
} from './self-check.js';

/** The rules the shipped ClusterRole grants, as a SelfSubjectRulesReview answers them. */
const readOnlyReview = {
  status: {
    incomplete: false,
    resourceRules: [
      { verbs: ['get', 'list', 'watch'], apiGroups: [''], resources: ['pods', 'nodes', 'services'] },
      { verbs: ['get', 'list', 'watch'], apiGroups: ['apps'], resources: ['deployments'] },
      { verbs: ['create'], apiGroups: ['authorization.k8s.io'], resources: ['selfsubjectrulesreviews'] },
      { verbs: ['get', 'update', 'patch'], apiGroups: [''], resources: ['secrets'], resourceNames: ['cloudmap-agent-key'] },
    ],
    nonResourceRules: [{ verbs: ['get'], nonResourceURLs: ['/healthz'] }],
  },
};

/** What `system:basic-user` grants every authenticated account, as a Kubernetes 1.28 or later API server reports it. */
const BASIC_USER_RULES = [
  { verbs: ['create'], apiGroups: ['authorization.k8s.io'], resources: ['selfsubjectaccessreviews', 'selfsubjectrulesreviews'] },
  { verbs: ['create'], apiGroups: ['authentication.k8s.io'], resources: ['selfsubjectreviews'] },
];

const withRule = (rule: Record<string, unknown>) => ({
  status: { ...readOnlyReview.status, resourceRules: [...readOnlyReview.status.resourceRules, rule] },
});

const decisions = (entries: ReadonlyArray<readonly [string, string]>) => ({
  EvaluationResults: entries.map(([EvalActionName, EvalDecision]) => ({ EvalActionName, EvalDecision, EvalResourceName: '*' })),
});

describe('kubeRulesReport', () => {
  it('passes the least-privilege ClusterRole the engine ships', () => {
    const report = kubeRulesReport(readOnlyReview);
    expect(report.refused).toBe(false);
    expect(report.findings).toEqual([]);
  });

  it('passes the reviews of itself every account holds, on top of that ClusterRole', () => {
    const review = { status: { ...readOnlyReview.status, resourceRules: [...readOnlyReview.status.resourceRules, ...BASIC_USER_RULES] } };
    const report = kubeRulesReport(review);
    expect(report.refused).toBe(false);
    expect(report.findings).toEqual([]);
  });

  it('still refuses a review of itself granted with more than create', () => {
    const report = kubeRulesReport(withRule({ verbs: ['create', 'delete'], apiGroups: ['authentication.k8s.io'], resources: ['selfsubjectreviews'] }));
    expect(report.refused).toBe(true);
    expect(report.findings[0]?.subject).toBe('authentication.k8s.io/selfsubjectreviews');
  });

  it('refuses create on a resource that only shares the name of a review', () => {
    const report = kubeRulesReport(withRule({ verbs: ['create'], apiGroups: ['example.com'], resources: ['selfsubjectreviews'] }));
    expect(report.refused).toBe(true);
    expect(report.findings[0]?.subject).toBe('example.com/selfsubjectreviews');
  });

  it('refuses a ServiceAccount that may write workloads', () => {
    const report = kubeRulesReport(withRule({ verbs: ['get', 'create', 'delete'], apiGroups: ['apps'], resources: ['deployments'] }));
    expect(report.refused).toBe(true);
    expect(report.findings[0]?.detail).toMatch(/create/);
    expect(report.findings[0]?.subject).toMatch(/deployments/);
  });

  it('refuses cluster-admin, whose star verb covers everything', () => {
    const report = kubeRulesReport(withRule({ verbs: ['*'], apiGroups: ['*'], resources: ['*'] }));
    expect(report.refused).toBe(true);
  });

  it('accepts get/update/patch pinned to its own key Secret, and refuses create on Secrets', () => {
    expect(KEY_SECRET_VERBS).toEqual(['get', 'update', 'patch']);
    const unpinned = kubeRulesReport(withRule({ verbs: ['get', 'update'], apiGroups: [''], resources: ['secrets'] }));
    expect(unpinned.refused).toBe(true);
    const created = kubeRulesReport(withRule({ verbs: ['create'], apiGroups: [''], resources: ['secrets'], resourceNames: ['cloudmap-agent-key'] }));
    expect(created.refused).toBe(true);
  });

  it('warns, without refusing, when it may read Secrets or ConfigMaps it never watches', () => {
    const report = kubeRulesReport(withRule({ verbs: ['get', 'list'], apiGroups: [''], resources: ['configmaps'] }));
    expect(report.refused).toBe(false);
    expect(report.findings.map((finding) => finding.class)).toEqual(['warn']);
  });

  it('reads a bare status object as well as the full review', () => {
    expect(kubeRulesReport(readOnlyReview.status).refused).toBe(false);
  });

  it('says the answer was incomplete instead of claiming a clean check', () => {
    const report = kubeRulesReport({ status: { ...readOnlyReview.status, incomplete: true } });
    expect(report.findings.some((finding) => finding.class === 'warn' && /incomplete/i.test(finding.detail))).toBe(true);
  });
});

describe('awsSimulationReport', () => {
  it('simulates exactly the actions of the published deny-list', () => {
    expect(SIMULATED_ACTIONS).toEqual([...AWS_REFUSE_ACTIONS, ...AWS_WARN_ACTIONS]);
    expect(AWS_REFUSE_ACTIONS).toContain('s3:GetObject');
    expect(AWS_REFUSE_ACTIONS).toContain('ec2:RunInstances');
    expect(AWS_WARN_ACTIONS).toEqual(['kms:Decrypt', 'sts:AssumeRole']);
  });

  it('passes a principal denied every simulated action', () => {
    const report = awsSimulationReport(decisions(SIMULATED_ACTIONS.map((action) => [action, 'implicitDeny'] as const)));
    expect(report.refused).toBe(false);
  });

  it('refuses one allowed refuse-class action, and names it', () => {
    const report = awsSimulationReport(decisions([['s3:GetObject', 'allowed'], ['kms:Decrypt', 'implicitDeny']]));
    expect(report.refused).toBe(true);
    expect(report.findings[0]?.subject).toBe('s3:GetObject');
  });

  it('only warns on kms:Decrypt', () => {
    const report = awsSimulationReport(decisions([['kms:Decrypt', 'allowed']]));
    expect(report.refused).toBe(false);
    expect(report.findings[0]?.class).toBe('warn');
  });

  it('ignores sts:AssumeRole when the hop was asked for', () => {
    const allowed = decisions([['sts:AssumeRole', 'allowed']]);
    expect(awsSimulationReport(allowed).findings).toHaveLength(1);
    expect(awsSimulationReport(allowed, { roleHop: true }).findings).toHaveLength(0);
  });

  it('catches a grant scoped to a discovered ARN, not only a broad one', () => {
    const report = awsSimulationReport({
      EvaluationResults: [{ EvalActionName: 's3:PutObject', EvalDecision: 'allowed', EvalResourceName: 'arn:aws:s3:::bucket/*' }],
    });
    expect(report.refused).toBe(true);
    expect(report.findings[0]?.detail).toMatch(/arn:aws:s3:::bucket/);
  });
});

describe('unavailableReport', () => {
  it('degrades when the check simply could not run', () => {
    const report = unavailableReport('aws', 'no adapter installed');
    expect(report.refused).toBe(false);
    expect(report.findings[0]?.class).toBe('unavailable');
  });

  it('refuses when the check was required, because a dedicated role is expected there', () => {
    const report = unavailableReport('aws', 'no adapter installed', { required: true });
    expect(report.refused).toBe(true);
    expect(report.findings[0]?.detail).toMatch(/CloudmapSelfCheck/);
  });
});

describe('assertSelfCheck', () => {
  it('exits 4 on a refusal', () => {
    const report = awsSimulationReport(decisions([['iam:PassRole', 'allowed']]));
    try {
      assertSelfCheck(report, {});
      expect.unreachable('the self-check must refuse');
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).exitCode).toBe(EXIT_AUTH);
      expect((error as CliError).message).toMatch(/iam:PassRole/);
    }
  });

  it('can be overridden explicitly, and the override is recorded in coverage', () => {
    const report = awsSimulationReport(decisions([['iam:PassRole', 'allowed']]));
    expect(() => assertSelfCheck(report, { accepted: true })).not.toThrow();
    const rows = selfCheckCoverage(report, { accepted: true });
    expect(rows[0]?.service).toBe('self-check');
    expect(rows[0]?.error).toMatch(/i-accept-excess-permissions/);
  });

  it('emits one coverage row per finding and none for a clean check', () => {
    expect(selfCheckCoverage(kubeRulesReport(readOnlyReview), {})).toEqual([]);
    const rows = selfCheckCoverage(unavailableReport('kubernetes', 'no adapter'), {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.provider).toBe('kubernetes');
    expect(rows[0]?.status).toBe('unsupported');
  });
});

describe('what the AWS check says it checked', () => {
  const kmsAllowed = { EvaluationResults: [{ EvalActionName: 'kms:Decrypt', EvalDecision: 'allowed', EvalResourceName: '*' }] };

  it('claims broad grants only while a single simulation has run', () => {
    // 05-TECH-DOC §12.2: call (1) evaluates each statement against the literal
    // resource `*`, so a grant scoped to one bucket or one role returns
    // implicitDeny and passes unnoticed. Saying otherwise is the over-claim the
    // section exists to prevent.
    const report = awsSimulationReport(kmsAllowed);
    expect(report.checked).toBe(AWS_CHECK_SCOPE);
    expect(report.checked).toMatch(/broad grants only/);
    expect(report.checked).not.toMatch(/discovered-resource/);
  });

  it('widens the sentence only when the discovered-ARN pass is part of the answer', () => {
    const report = awsSimulationReport(kmsAllowed, { discoveredResources: true });
    expect(report.checked).toBe(AWS_CHECK_SCOPE_DISCOVERED);
  });
});
