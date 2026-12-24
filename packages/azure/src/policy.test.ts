// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { REQUIRED_ACTIONS, azureRoleDocument, policy, uncoveredActions } from './policy.js';

describe('policy', () => {
  it('re-exports the engine entry rather than restating the role', () => {
    const [entry] = policy();
    expect(entry?.provider).toBe('azure');
    expect(entry?.format).toBe('role-json');
    expect(JSON.parse(entry?.text ?? '')).toEqual(azureRoleDocument());
  });

  it('ships exactly one policy entry', () => {
    expect(policy()).toHaveLength(1);
  });
});

describe('uncoveredActions', () => {
  it('confirms the shipped Reader role covers every query this package runs', () => {
    expect(uncoveredActions()).toEqual([]);
    expect(REQUIRED_ACTIONS.length).toBeGreaterThan(0);
  });

  it('names what is missing when a role grants too little', () => {
    const narrow = { ...azureRoleDocument(), permissions: [{ actions: ['Microsoft.Resources/subscriptions/read'], notActions: [], dataActions: [], notDataActions: [] }] };
    expect(uncoveredActions(narrow)).toContain('Microsoft.ResourceGraph/resources/read');
  });

  it('honours a notActions that takes an action back', () => {
    const clawback = {
      ...azureRoleDocument(),
      permissions: [{ actions: ['*/read'], notActions: ['Microsoft.ResourceGraph/resources/read'], dataActions: [], notDataActions: [] }],
    };
    expect(clawback.permissions[0]?.notActions).toHaveLength(1);
    expect(uncoveredActions(clawback)).toContain('Microsoft.ResourceGraph/resources/read');
  });
});
