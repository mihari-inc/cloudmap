// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { ANCESTOR_KINDS, ancestorChain, parentAncestor, parseAncestor, scopeRows } from './ancestors.js';
import { INSTANCE_PROD, NESTED_ASSETS } from './__fixtures__/cai.js';

describe('parseAncestor', () => {
  it('reads the three CAI ancestor forms', () => {
    expect(parseAncestor('projects/883294100292')).toEqual({ kind: 'project', id: '883294100292' });
    expect(parseAncestor('folders/412299887766')).toEqual({ kind: 'folder', id: '412299887766' });
    expect(parseAncestor('organizations/700100200300')).toEqual({ kind: 'organization', id: '700100200300' });
  });

  it('refuses anything else rather than guessing', () => {
    expect(parseAncestor('billingAccounts/0X0X')).toBeUndefined();
    expect(ANCESTOR_KINDS).toEqual(['project', 'folder', 'organization']);
  });
});

describe('ancestorChain', () => {
  it('keeps the CAI order: self first, organization last', () => {
    expect(ancestorChain(INSTANCE_PROD).map((a) => a.id)).toEqual([
      'lantern-prod-01',
      '5566778899',
      '412299887766',
      '700100200300',
    ]);
  });

  it('names the immediate parent of an asset, never re-derived from its name', () => {
    // A workload's parent is its project; a scope row's parent is the next ancestor up.
    expect(parentAncestor(INSTANCE_PROD)).toEqual({ kind: 'project', id: 'lantern-prod-01' });
    const project = scopeRows(NESTED_ASSETS).find((row) => row.name.endsWith('projects/lantern-prod-01'));
    expect(project === undefined ? undefined : parentAncestor(project)).toEqual({ kind: 'folder', id: '5566778899' });
  });
});

describe('scopeRows', () => {
  it('synthesises one row per distinct ancestor across three nesting levels', () => {
    const rows = scopeRows(NESTED_ASSETS);
    expect(rows.map((row) => row.name)).toEqual([
      '//cloudresourcemanager.googleapis.com/organizations/700100200300',
      '//cloudresourcemanager.googleapis.com/folders/412299887766',
      '//cloudresourcemanager.googleapis.com/folders/5566778899',
      '//cloudresourcemanager.googleapis.com/folders/9911223344',
      '//cloudresourcemanager.googleapis.com/projects/lantern-prod-01',
      '//cloudresourcemanager.googleapis.com/projects/lantern-stage-02',
    ]);
  });

  it('gives every synthesised row the ancestry of the asset it was seen under', () => {
    const project = scopeRows(NESTED_ASSETS).find((row) => row.name.endsWith('projects/lantern-prod-01'));
    expect(project?.ancestors).toEqual([
      'projects/lantern-prod-01',
      'folders/5566778899',
      'folders/412299887766',
      'organizations/700100200300',
    ]);
  });
});
