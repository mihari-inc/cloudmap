// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { GCP_TYPES, KNOWN_CATEGORIES, KNOWN_KINDS } from '@mihari/cloudmap';

import { GROUP_BY_PROJECT_KIND, SCOPE_KINDS, typeInfo } from './registry.js';

describe('the shipped Google Cloud registry', () => {
  it('resolves every row it ships, with no unknown left behind', () => {
    const unresolved = GCP_TYPES.filter((entry) => !typeInfo(entry.type).known);
    expect(unresolved.map((entry) => entry.type)).toEqual([]);
  });

  it('resolves every row onto the kind, category and service it declares', () => {
    const mismatched = GCP_TYPES.filter((entry) => {
      const resolved = typeInfo(entry.type);
      return resolved.kind !== entry.kind || resolved.category !== entry.category || resolved.service !== entry.service;
    });
    expect(mismatched.map((entry) => entry.type)).toEqual([]);
  });

  it('keeps every row inside the documented taxonomy', () => {
    const kinds = new Set<string>(KNOWN_KINDS);
    const categories = new Set<string>(KNOWN_CATEGORIES);
    expect(GCP_TYPES.filter((entry) => !kinds.has(entry.kind)).map((entry) => entry.type)).toEqual([]);
    expect(GCP_TYPES.filter((entry) => !categories.has(entry.category)).map((entry) => entry.type)).toEqual([]);
  });

  it('names each row once, and spells its service as the CAI host does', () => {
    const types = GCP_TYPES.map((entry) => entry.type);
    expect(new Set(types).size).toBe(types.length);
    const wrongService = GCP_TYPES.filter((entry) => entry.type.split('.googleapis.com/')[0] !== entry.service);
    expect(wrongService.map((entry) => entry.type)).toEqual([]);
  });

  it('gives Group By project and Group By folder the kinds they walk the tree for', () => {
    expect(typeInfo('cloudresourcemanager.googleapis.com/Project').kind).toBe(GROUP_BY_PROJECT_KIND);
    expect(typeInfo('cloudresourcemanager.googleapis.com/Project').kind).toBe('account');
    expect(typeInfo('cloudresourcemanager.googleapis.com/Folder').kind).toBe('folder');
    expect(typeInfo('cloudresourcemanager.googleapis.com/Organization').kind).toBe('organization');
    expect(SCOPE_KINDS).toEqual(['organization', 'folder', 'account']);
  });

  it('covers the asset types the Terraform alias table already points at', () => {
    const shipped = new Set(GCP_TYPES.map((entry) => entry.type));
    const aliased = [
      'compute.googleapis.com/Instance',
      'compute.googleapis.com/Network',
      'compute.googleapis.com/Subnetwork',
      'container.googleapis.com/Cluster',
      'run.googleapis.com/Service',
      'sqladmin.googleapis.com/Instance',
      'storage.googleapis.com/Bucket',
      'pubsub.googleapis.com/Topic',
      'dns.googleapis.com/ManagedZone',
      'secretmanager.googleapis.com/Secret',
    ];
    expect(aliased.filter((type) => !shipped.has(type))).toEqual([]);
  });
});
