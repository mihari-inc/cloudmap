// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { NEVER_WATCHED, WATCHED_RESOURCES } from './resources.js';
import { GRANTED_NOT_WATCHED, REVIEW_RESOURCE, clusterRole, grantKey, grantedResources, keySecretRole, policy, uncoveredResources } from './policy.js';

const inventoryRules = clusterRole().rules.filter((rule) => !rule.resources.includes(REVIEW_RESOURCE));

describe('the ClusterRole this collector needs', () => {
  it('lists no secrets and no configmaps at all', () => {
    const listed = clusterRole().rules.flatMap((rule) => rule.resources);
    for (const forbidden of NEVER_WATCHED) expect(listed).not.toContain(forbidden);
    expect(JSON.stringify(clusterRole())).not.toContain('secrets');
    expect(JSON.stringify(clusterRole())).not.toContain('configmaps');
  });

  it('grants only get, list and watch on every inventory rule', () => {
    expect(inventoryRules.length).toBeGreaterThan(0);
    for (const rule of inventoryRules) expect([...rule.verbs].sort()).toEqual(['get', 'list', 'watch']);
  });

  it('has exactly one non-read rule: the start-up self-check, which creates no object', () => {
    const others = clusterRole().rules.filter((rule) => rule.resources.includes(REVIEW_RESOURCE));
    expect(others).toHaveLength(1);
    expect(others[0]).toMatchObject({ apiGroups: ['authorization.k8s.io'], resources: [REVIEW_RESOURCE], verbs: ['create'] });
    expect(clusterRole().rules.flatMap((rule) => rule.verbs).filter((verb) => verb === 'create')).toHaveLength(1);
  });

  it('covers every resource the collector actually watches', () => {
    expect(uncoveredResources()).toEqual([]);
    expect(uncoveredResources([...WATCHED_RESOURCES, { group: '', version: 'v1', plural: 'secrets', kind: 'Secret', namespaced: true }])).toEqual(['secrets']);
  });

  it('grants nothing it does not watch, beyond the documented ratchet', () => {
    // The other direction of the same contract. `uncoveredResources` proves the
    // agent can read what it watches; without this, the role could grant any
    // amount of read access nothing ever opens and no test would notice.
    const watched = new Set(WATCHED_RESOURCES.map((resource) => grantKey(resource.group, resource.plural)));
    const excess = grantedResources().filter(
      (granted) => !watched.has(granted) && granted !== grantKey('authorization.k8s.io', REVIEW_RESOURCE),
    );
    expect([...excess].sort()).toEqual([...GRANTED_NOT_WATCHED].sort());
  });

  it('keeps the agent key Role pinned to one Secret and never lets it create one', () => {
    const rule = keySecretRole().rules[0];
    expect(rule?.resourceNames).toEqual(['cloudmap-agent-key']);
    expect(rule?.verbs).not.toContain('create');
    expect(keySecretRole().namespace).not.toBeNull();
  });

  it('prints the RBAC the engine ships, never a second copy of it', () => {
    expect(policy()).toHaveLength(1);
    expect(policy()[0]?.format).toBe('rbac-yaml');
    expect(policy()[0]?.text).toContain('kind: ClusterRole');
  });
});
