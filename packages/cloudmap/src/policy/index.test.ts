// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CloudmapError } from '../errors.js';
import { POLICY_PROVIDERS, policies, policyFor, policyTexts } from './index.js';

describe('the policies catalogue', () => {
  it('covers the providers the engine ships a policy for', () => {
    // Asserted as a set: providers are added one package at a time, and the
    // catalogue key order is the printing order, not an alphabetical promise.
    expect([...POLICY_PROVIDERS].sort()).toEqual(expect.arrayContaining(['aws', 'gcp', 'k8s']));
    expect(Object.keys(policies).sort()).toEqual([...POLICY_PROVIDERS].sort());
  });

  it('describes the Google Cloud entry as a role grant', () => {
    expect(policies.gcp.format).toBe('gcp-roles');
    expect(policies.gcp.filename).toBe('cloudmap-gcp-roles.yaml');
    expect(policies.gcp.text).toContain('roles/cloudasset.viewer');
    expect(policies.gcp.text).toContain('roles/browser');
    expect(policies.gcp.text.endsWith('\n')).toBe(true);
  });

  it('is frozen so a caller cannot mutate the shipped text', () => {
    expect(Object.isFrozen(policies)).toBe(true);
    expect(Object.isFrozen(policies.aws)).toBe(true);
  });

  it('describes the AWS entry as an IAM json document', () => {
    expect(policies.aws.format).toBe('iam-json');
    expect(policies.aws.filename).toBe('cloudmap-aws-policy.json');
    expect(JSON.parse(policies.aws.text)).toHaveProperty('Version', '2012-10-17');
  });

  it('describes the Kubernetes entry as rbac yaml', () => {
    expect(policies.k8s.format).toBe('rbac-yaml');
    expect(policies.k8s.filename).toBe('cloudmap-k8s-rbac.yaml');
    expect(policies.k8s.text).toContain('kind: ClusterRole');
    expect(policies.k8s.text).toContain('kind: Role');
  });

  it('never ships a policy whose text is empty', () => {
    for (const entry of policyTexts()) {
      expect(entry.text.length).toBeGreaterThan(0);
      expect(entry.text.endsWith('\n')).toBe(true);
    }
  });
});

describe('policyFor', () => {
  it('returns the entry for a known provider', () => {
    expect(policyFor('aws').format).toBe('iam-json');
    expect(policyFor('k8s').format).toBe('rbac-yaml');
  });

  it('throws a typed error for an unknown provider', () => {
    expect(() => policyFor('oracle' as 'aws')).toThrowError(CloudmapError);
    try {
      policyFor('alibaba' as 'aws');
    } catch (error) {
      expect((error as CloudmapError).code).toBe('E_POLICY_UNKNOWN_PROVIDER');
    }
  });
});

describe('the shipped policies satisfy their own guard rails', () => {
  it('reports no violation for either provider', () => {
    for (const entry of policyTexts()) {
      expect(entry.violations).toEqual([]);
    }
  });

  it('never contains a managed-policy name the printer refuses', () => {
    expect(policies.aws.text).not.toContain('ReadOnlyAccess');
  });
});
