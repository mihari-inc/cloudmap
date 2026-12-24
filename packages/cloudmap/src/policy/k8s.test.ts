// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  K8S_AGENT_KEY_SECRET_NAME,
  K8S_RBAC_YAML,
  k8sClusterRole,
  k8sKeySecretRole,
  k8sRbacDocuments,
  k8sRbacYaml,
} from './k8s.js';
import { parseRbacDocuments } from './rbac-yaml.js';
import { validateK8sRbac } from './validate.js';

const fileText = readFileSync(fileURLToPath(new URL('./k8s.yaml', import.meta.url)), 'utf8');

describe('k8s.yaml and its embedded copy', () => {
  it('ships the file and the module constant byte for byte identical', () => {
    expect(K8S_RBAC_YAML).toBe(fileText);
  });

  it('exposes the same text through the accessor', () => {
    expect(k8sRbacYaml()).toBe(fileText);
  });

  it('parses into exactly two RBAC documents', () => {
    const documents = parseRbacDocuments(fileText);
    expect(documents.map((d) => d.kind)).toEqual(['ClusterRole', 'Role']);
  });

  it('parses through the module accessor as well', () => {
    expect(k8sRbacDocuments().map((d) => d.kind)).toEqual(['ClusterRole', 'Role']);
  });

  it('declares the rbac.authorization.k8s.io/v1 api version on both documents', () => {
    for (const document of k8sRbacDocuments()) {
      expect(document.apiVersion).toBe('rbac.authorization.k8s.io/v1');
    }
  });
});

describe('the ClusterRole', () => {
  const clusterRole = k8sClusterRole();

  it('never mentions secrets', () => {
    const resources = clusterRole.rules.flatMap((r) => [...r.resources]);
    expect(resources).not.toContain('secrets');
  });

  it('never mentions configmaps', () => {
    const resources = clusterRole.rules.flatMap((r) => [...r.resources]);
    expect(resources).not.toContain('configmaps');
  });

  it('grants only get/list/watch on every inventory rule', () => {
    const inventoryRules = clusterRole.rules.filter(
      (r) => !r.apiGroups.includes('authorization.k8s.io'),
    );
    expect(inventoryRules.length).toBeGreaterThan(0);
    for (const rule of inventoryRules) {
      expect([...rule.verbs].sort()).toEqual(['get', 'list', 'watch']);
    }
  });

  it('covers the documented core kinds', () => {
    const core = clusterRole.rules.find((r) => r.apiGroups.includes('') && r.resources.includes('pods'));
    expect(core?.resources).toEqual([
      'namespaces',
      'nodes',
      'pods',
      'services',
      'persistentvolumeclaims',
      'persistentvolumes',
    ]);
  });

  it('covers workloads, endpoints, networking, storage and autoscaling', () => {
    const resources = new Set(clusterRole.rules.flatMap((r) => [...r.resources]));
    for (const expected of [
      'deployments',
      'statefulsets',
      'daemonsets',
      'replicasets',
      'jobs',
      'cronjobs',
      'endpointslices',
      'ingresses',
      'ingressclasses',
      'networkpolicies',
      'storageclasses',
      'horizontalpodautoscalers',
    ]) {
      expect(resources).toContain(expected);
    }
  });

  it('grants no write verb outside the self-check review', () => {
    const written = clusterRole.rules.filter((r) =>
      r.verbs.some((v) => !['get', 'list', 'watch'].includes(v)),
    );
    expect(written.map((r) => [...r.resources])).toEqual([['selfsubjectrulesreviews']]);
    expect(written[0]?.verbs).toEqual(['create']);
  });
});

describe('the namespaced Role on the agent key Secret', () => {
  const role = k8sKeySecretRole();

  it('is namespaced and named for the agent key', () => {
    expect(role.kind).toBe('Role');
    expect(role.name).toContain('cloudmap-agent-key');
  });

  it('holds exactly one rule', () => {
    expect(role.rules).toHaveLength(1);
  });

  it('is limited to secrets by resourceNames', () => {
    const rule = role.rules[0];
    expect(rule?.apiGroups).toEqual(['']);
    expect(rule?.resources).toEqual(['secrets']);
    expect(rule?.resourceNames).toEqual([K8S_AGENT_KEY_SECRET_NAME]);
  });

  it('grants get/update/patch only', () => {
    expect(role.rules[0]?.verbs).toEqual(['get', 'update', 'patch']);
  });

  it('never grants create', () => {
    expect(role.rules[0]?.verbs).not.toContain('create');
  });

  it('never grants delete, list or watch on the Secret', () => {
    const verbs = role.rules[0]?.verbs ?? [];
    for (const forbidden of ['create', 'delete', 'deletecollection', 'list', 'watch', '*']) {
      expect(verbs).not.toContain(forbidden);
    }
  });
});

describe('the RBAC validator', () => {
  it('accepts the shipped documents', () => {
    expect(validateK8sRbac(k8sRbacDocuments())).toEqual([]);
  });

  it('rejects a rule that lists secrets without resourceNames', () => {
    const violations = validateK8sRbac([
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRole',
        name: 'bad',
        namespace: null,
        rules: [{ apiGroups: [''], resources: ['secrets'], verbs: ['get'], resourceNames: [] }],
      },
    ]);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('rejects a rule that lists configmaps', () => {
    const violations = validateK8sRbac([
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRole',
        name: 'bad',
        namespace: null,
        rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'], resourceNames: [] }],
      },
    ]);
    expect(violations.some((v) => v.includes('configmaps'))).toBe(true);
  });

  it('rejects create on a Secret', () => {
    const violations = validateK8sRbac([
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'Role',
        name: 'bad',
        namespace: 'default',
        rules: [
          {
            apiGroups: [''],
            resources: ['secrets'],
            verbs: ['create'],
            resourceNames: ['cloudmap-agent-key'],
          },
        ],
      },
    ]);
    expect(violations.some((v) => v.includes('create'))).toBe(true);
  });

  it('rejects a wildcard verb', () => {
    const violations = validateK8sRbac([
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRole',
        name: 'bad',
        namespace: null,
        rules: [{ apiGroups: [''], resources: ['pods'], verbs: ['*'], resourceNames: [] }],
      },
    ]);
    expect(violations.some((v) => v.includes('*'))).toBe(true);
  });
});

describe('parseRbacDocuments', () => {
  it('ignores comment lines and blank lines', () => {
    const documents = parseRbacDocuments(
      [
        '# a comment',
        'apiVersion: rbac.authorization.k8s.io/v1',
        'kind: ClusterRole',
        'metadata:',
        '  name: sample',
        'rules:',
        '',
        '  # another comment',
        '  - apiGroups: [""]',
        '    resources: ["pods"]',
        '    verbs: ["get", "list", "watch"]',
      ].join('\n'),
    );
    expect(documents).toHaveLength(1);
    expect(documents[0]?.rules[0]?.resources).toEqual(['pods']);
    expect(documents[0]?.rules[0]?.apiGroups).toEqual(['']);
  });

  it('throws a typed error on an unknown kind', () => {
    expect(() =>
      parseRbacDocuments(
        ['apiVersion: v1', 'kind: Pod', 'metadata:', '  name: nope', 'rules:'].join('\n'),
      ),
    ).toThrowError(/E_POLICY_INVALID/);
  });

  it('throws a typed error when a document has no name', () => {
    expect(() =>
      parseRbacDocuments(
        ['apiVersion: rbac.authorization.k8s.io/v1', 'kind: ClusterRole', 'rules:'].join('\n'),
      ),
    ).toThrowError(/E_POLICY_INVALID/);
  });
});
