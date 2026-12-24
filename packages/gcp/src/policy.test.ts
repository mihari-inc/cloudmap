// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { policies } from '@mihari/cloudmap/policy';

import { GCP_ROLE_NAMES, policy, policyText, roles } from './policy.js';

describe('the provider policy', () => {
  it('re-exports the engine entry rather than restating it', () => {
    expect(policy()).toEqual(policies.gcp);
    expect(policyText()).toBe(policies.gcp.text);
  });

  it('prints both roles, and prints them in the document', () => {
    expect(roles()).toEqual(['roles/cloudasset.viewer', 'roles/browser']);
    expect(GCP_ROLE_NAMES).toEqual(['roles/cloudasset.viewer', 'roles/browser']);
    for (const role of roles()) expect(policyText()).toContain(role);
  });

  it('never prints a role that would reach a data plane', () => {
    for (const forbidden of ['roles/viewer', 'roles/editor', 'roles/owner', 'roles/storage.objectViewer']) {
      expect(policyText().includes(`- ${forbidden}\n`)).toBe(false);
    }
  });

  it('names the file an operator should save it as', () => {
    expect(policy().filename).toBe('cloudmap-gcp-roles.yaml');
    expect(policy().format).toBe('gcp-roles');
  });
});
