// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isKnownCategory, isKnownKind } from '../model/kinds.js';
import { AWS_TYPES, AWS_TYPES_GENERATOR } from './aws-types.js';
import { TYPE_ALIASES, resolveAlias } from './iac-aliases.js';
import { createRegistry, defaultRegistry, fullRegistry, resolveIacType, resolveType } from './index.js';
import { LAZY_PROVIDERS, isLazyProvider, loadProviderTypes, loadRegistry } from './lazy.js';
import { K8S_TYPES } from './k8s-types.js';

describe('aws-types.json (generated)', () => {
  it('carries a DO NOT EDIT banner, the generator version and at least 1000 rows', () => {
    const raw = JSON.parse(readFileSync(fileURLToPath(new URL('./aws-types.json', import.meta.url)), 'utf8')) as Record<string, unknown>;
    expect(String(raw['$comment'])).toMatch(/DO NOT EDIT/);
    expect(AWS_TYPES_GENERATOR.sourceVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(AWS_TYPES_GENERATOR.version).toBeTruthy();
    expect(AWS_TYPES.length).toBeGreaterThanOrEqual(1000);
  });

  it('every row has a known kind and category, and the curated rows carry their kinds', () => {
    for (const row of AWS_TYPES) {
      expect(row.provider).toBe('aws');
      expect(isKnownKind(row.kind)).toBe(true);
      expect(isKnownCategory(row.category)).toBe(true);
      expect(row.service).toMatch(/^[a-z0-9]+$/);
    }
    const byType = new Map(AWS_TYPES.map((r) => [r.type, r]));
    expect(byType.get('AWS::EC2::Instance')).toMatchObject({ kind: 'instance', category: 'compute', service: 'ec2' });
    expect(byType.get('AWS::EC2::NetworkAcl')).toMatchObject({ kind: 'network_acl', category: 'security' });
    expect(byType.get('AWS::ElasticLoadBalancingV2::LoadBalancer')).toMatchObject({ kind: 'load_balancer', service: 'elbv2' });
    expect(byType.get('AWS::S3::Bucket')).toMatchObject({ kind: 'bucket', category: 'storage', global: true });
    expect(byType.get('AWS::IAM::Role')).toMatchObject({ kind: 'iam_role', category: 'access_control', global: true });
    expect(byType.get('AWS::Lambda::Function')?.global).toBeFalsy();
  });
});

describe('k8s-types (hand-written)', () => {
  it('keys rows by group/Kind without version and covers the workload tree', () => {
    const keys = K8S_TYPES.map((r) => r.type);
    for (const k of ['cm::Cluster', 'core/Namespace', 'core/Node', 'apps/Deployment', 'apps/ReplicaSet', 'core/Pod', 'cm::Container', 'core/Service', 'networking.k8s.io/Ingress']) {
      expect(keys).toContain(k);
    }
    for (const row of K8S_TYPES) {
      expect(row.provider).toBe('kubernetes');
      expect(row.type).not.toMatch(/\/v\d/);
      expect(isKnownKind(row.kind)).toBe(true);
    }
  });
});

describe('iac aliases', () => {
  it('has roughly 200 rows with unique aliases', () => {
    expect(TYPE_ALIASES.length).toBeGreaterThanOrEqual(180);
    expect(new Set(TYPE_ALIASES.map((a) => `${a.format}:${a.alias}`)).size).toBe(TYPE_ALIASES.length);
  });

  it('every alias resolves to a canonical type of its provider', () => {
    for (const alias of TYPE_ALIASES) {
      const resolved = resolveType(alias.provider, alias.type);
      expect(resolved.provider).toBe(alias.provider);
      expect(resolved.type).toBe(alias.type);
      if (alias.provider === 'aws') expect(resolved.known).toBe(true);
      if (alias.provider === 'azure') expect(alias.type).toBe(alias.type.toLowerCase());
      if (alias.provider === 'gcp') expect(alias.type).toMatch(/^[a-z]+\.googleapis\.com\/[A-Z]/);
      if (alias.provider === 'kubernetes') expect(resolved.known).toBe(true);
    }
  });

  it('maps the documented rows', () => {
    expect(resolveAlias('aws_instance')).toMatchObject({ provider: 'aws', type: 'AWS::EC2::Instance' });
    expect(resolveAlias('aws_alb')?.type).toBe('AWS::ElasticLoadBalancingV2::LoadBalancer');
    expect(resolveAlias('google_compute_instance')).toMatchObject({ provider: 'gcp', type: 'compute.googleapis.com/Instance' });
    expect(resolveAlias('azurerm_linux_virtual_machine')).toMatchObject({ provider: 'azure', type: 'microsoft.compute/virtualmachines' });
    expect(resolveAlias('kubernetes_deployment_v1')).toMatchObject({ provider: 'kubernetes', type: 'apps/v1/Deployment' });
    expect(resolveAlias('aws:ec2/instance:Instance', 'pulumi')).toMatchObject({ provider: 'aws', type: 'AWS::EC2::Instance' });
    expect(resolveAlias('AWS::EC2::Instance', 'cloudformation')).toMatchObject({ provider: 'aws', type: 'AWS::EC2::Instance' });
    expect(resolveAlias('does_not_exist')).toBeUndefined();
  });

  it('resolveIacType resolves azurerm_*/google_* rows through the shipped registries', () => {
    const vm = resolveIacType('azurerm_linux_virtual_machine');
    // The Azure registry landed with its provider package: the alias now
    // resolves to a real row, not to the ARM-namespace category fallback.
    expect(vm).toMatchObject({ aliased: true, provider: 'azure', type: 'microsoft.compute/virtualmachines', kind: 'instance', category: 'compute', known: true });
    const gce = resolveIacType('google_compute_instance');
    // The Google registry landed with its provider package: the alias now
    // resolves to a real row, not to the API-name category fallback.
    expect(gce).toMatchObject({ aliased: true, provider: 'gcp', type: 'compute.googleapis.com/Instance', kind: 'instance', category: 'compute', known: true });
    expect(resolveIacType('google_storage_bucket').category).toBe('storage');
    expect(resolveIacType('azurerm_storage_account').category).toBe('storage');
  });

  it('resolveIacType keeps unaliased rows under the terraform provider and never throws', () => {
    const r = resolveIacType('random_pet');
    expect(r).toMatchObject({ aliased: false, provider: 'terraform', type: 'terraform:random_pet', typeKey: 'terraform:random_pet', kind: 'unknown', category: 'unknown', known: false });
    expect(() => resolveIacType('')).not.toThrow();
    expect(resolveIacType('aws_instance')).toMatchObject({ aliased: true, provider: 'aws', kind: 'instance', known: true });
  });
});

describe('resolveType', () => {
  it('resolves AWS, Kubernetes (version-less key) and synthetic types', () => {
    expect(resolveType('aws', 'AWS::EC2::Instance')).toMatchObject({ kind: 'instance', category: 'compute', service: 'ec2', typeKey: 'AWS::EC2::Instance', known: true });
    expect(resolveType('kubernetes', 'apps/v1/Deployment')).toMatchObject({ kind: 'k8s_workload', typeKey: 'apps/Deployment', known: true });
    expect(resolveType('kubernetes', 'apps/v1beta2/Deployment').typeKey).toBe('apps/Deployment');
    expect(resolveType('kubernetes', 'v1/Pod')).toMatchObject({ kind: 'k8s_pod', typeKey: 'core/Pod' });
    expect(resolveType('kubernetes', 'cm::Cluster')).toMatchObject({ kind: 'container_cluster' });
    expect(resolveType('aws', 'cm::Region')).toMatchObject({ kind: 'region', category: 'management' });
  });

  it('never throws on unknown types and falls back to kind unknown + service category', () => {
    expect(resolveType('aws', 'AWS::Nonexistent::Thing')).toMatchObject({ kind: 'unknown', service: 'nonexistent', known: false });
    expect(resolveType('aws', 'AWS::IAM::FutureThing')).toMatchObject({ kind: 'unknown', category: 'access_control', known: false });
    expect(resolveType('aws', 'garbage')).toMatchObject({ kind: 'unknown', category: 'unknown', known: false });
    // A lazily-split provider degrades EXACTLY like one of its own unregistered types:
    // `kind: 'unknown'` with its own namespace's category. Not a throw, and — the part
    // that matters — not a neighbouring provider's row wearing an Azure type.
    expect(resolveType('azure', 'Microsoft.Network/virtualNetworks')).toMatchObject({ provider: 'azure', type: 'microsoft.network/virtualnetworks', kind: 'unknown', category: 'networking', known: false });
    expect(resolveType('azure', 'Microsoft.Network/futureThings')).toMatchObject({ kind: 'unknown', category: 'networking', known: false });
    expect(resolveType('gcp', 'sqladmin.googleapis.com/Instance')).toMatchObject({ provider: 'gcp', kind: 'unknown', category: 'database', known: false });
    expect(resolveType('gcp', 'sqladmin.googleapis.com/FutureThing')).toMatchObject({ kind: 'unknown', category: 'database', known: false });
    expect(resolveType('kubernetes', 'example.io/v1/Widget')).toMatchObject({ kind: 'unknown', typeKey: 'example.io/Widget', known: false });
    expect(resolveType('terraform', '')).toMatchObject({ kind: 'unknown', category: 'unknown' });
  });
});

describe('lazy provider tables', () => {
  it('names the providers whose rows are fetched rather than bundled', () => {
    expect([...LAZY_PROVIDERS].sort()).toEqual(['azure', 'gcp']);
    expect(isLazyProvider('azure')).toBe(true);
    expect(isLazyProvider('aws')).toBe(false);
    expect(defaultRegistry.entries.some((entry) => entry.provider === 'azure' || entry.provider === 'gcp')).toBe(false);
  });

  it('resolves the same rows as the all-provider registry once the table is loaded', async () => {
    const registry = await loadRegistry(['azure', 'gcp']);
    expect(registry.resolve('azure', 'Microsoft.Network/virtualNetworks')).toEqual(fullRegistry.resolve('azure', 'Microsoft.Network/virtualNetworks'));
    expect(registry.resolve('azure', 'microsoft.compute/virtualmachines')).toMatchObject({ kind: 'instance', category: 'compute', known: true });
    expect(registry.resolve('gcp', 'sqladmin.googleapis.com/Instance')).toMatchObject({ kind: 'database', category: 'database', known: true });
    // The eager rows travel with them, so one registry answers for the whole estate.
    expect(registry.resolve('aws', 'AWS::EC2::Instance')).toMatchObject({ kind: 'instance', known: true });
  });

  it('loads one provider without pulling its neighbour in', async () => {
    const registry = await loadRegistry(['azure']);
    expect(registry.resolve('azure', 'microsoft.compute/virtualmachines').known).toBe(true);
    expect(registry.resolve('gcp', 'compute.googleapis.com/Instance').known).toBe(false);
  });

  it('hands an eager-only estate the default registry itself, so nothing is rebuilt', async () => {
    expect(await loadRegistry(['aws', 'kubernetes'])).toBe(defaultRegistry);
    expect(await loadRegistry([])).toBe(defaultRegistry);
    expect(await loadProviderTypes('aws')).toEqual([]);
  });

  it('memoises: the same provider set comes back as the same frozen instance', async () => {
    const [first, second] = await Promise.all([loadRegistry(['gcp']), loadRegistry(['gcp'])]);
    expect(first).toBe(second);
    expect(await loadRegistry(['gcp', 'gcp'])).toBe(first);
    expect(Object.isFrozen(first.entries)).toBe(true);
    expect(await loadRegistry(['azure', 'gcp'])).not.toBe(first);
  });
});

describe('createRegistry', () => {
  it('is immutable: with() returns a new registry and leaves the default untouched', () => {
    const custom = { provider: 'azure', type: 'microsoft.quantum/workspaces', kind: 'instance', category: 'compute', service: 'quantum' } as const;
    const extended = defaultRegistry.with([custom]);
    expect(extended).not.toBe(defaultRegistry);
    expect(extended.resolve('azure', 'Microsoft.Quantum/workspaces')).toMatchObject({ kind: 'instance', known: true });
    expect(defaultRegistry.resolve('azure', 'microsoft.quantum/workspaces').known).toBe(false);
    expect(Object.isFrozen(extended.entries)).toBe(true);
  });

  it('later entries override earlier ones for the same (provider, typeKey)', () => {
    const reg = createRegistry([
      { provider: 'aws', type: 'X::Y::Z', kind: 'queue', category: 'messaging', service: 'y' },
      { provider: 'aws', type: 'X::Y::Z', kind: 'topic', category: 'messaging', service: 'y' },
    ]);
    expect(reg.lookup('aws', 'X::Y::Z')?.kind).toBe('topic');
    expect(reg.lookup('gcp', 'X::Y::Z')).toBeUndefined();
  });
});
