// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { AZURE_READER_ROLE_ID, AZURE_READER_ROLE_NAME, azureRoleDocument } from './azure.js';
import { policies, policyFor, policyTexts } from './index.js';
import { validateAzureRole } from './validate.js';

describe('azureRoleDocument', () => {
  it('is the built-in Reader role, by its well-known definition id', () => {
    const role = azureRoleDocument();
    expect(role.roleName).toBe(AZURE_READER_ROLE_NAME);
    expect(role.roleDefinitionId).toBe(AZURE_READER_ROLE_ID);
    expect(role.roleDefinitionResourceId).toBe(`/providers/Microsoft.Authorization/roleDefinitions/${AZURE_READER_ROLE_ID}`);
  });

  it('grants reads of the control plane and nothing else', () => {
    const [permission] = azureRoleDocument().permissions;
    expect(permission?.actions).toEqual(['*/read']);
    expect(permission?.notActions).toEqual([]);
  });

  it('grants NO data action, so no blob, row or secret value is ever readable', () => {
    for (const permission of azureRoleDocument().permissions) {
      expect(permission.dataActions).toEqual([]);
      expect(permission.notDataActions).toEqual([]);
    }
  });
});

describe('validateAzureRole', () => {
  it('passes the shipped role', () => {
    expect(validateAzureRole(azureRoleDocument())).toEqual([]);
  });

  it('rejects a write action', () => {
    const role = { ...azureRoleDocument(), permissions: [{ actions: ['*/read', 'Microsoft.Compute/virtualMachines/write'], notActions: [], dataActions: [], notDataActions: [] }] };
    expect(validateAzureRole(role)).toContainEqual(expect.stringContaining('write'));
  });

  it('rejects a data action, whatever it reads', () => {
    const role = { ...azureRoleDocument(), permissions: [{ actions: ['*/read'], notActions: [], dataActions: ['Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read'], notDataActions: [] }] };
    expect(validateAzureRole(role)).toContainEqual(expect.stringContaining('data plane'));
  });

  it('rejects a bare wildcard that would grant everything', () => {
    const role = { ...azureRoleDocument(), permissions: [{ actions: ['*'], notActions: [], dataActions: [], notDataActions: [] }] };
    expect(validateAzureRole(role)).toContainEqual(expect.stringContaining('*'));
  });
});

describe('policies.azure', () => {
  it('is DATA in the engine, so `cloudmap policy azure` needs no provider package', () => {
    expect(policies.azure.provider).toBe('azure');
    expect(policies.azure.format).toBe('role-json');
    expect(policies.azure.filename).toBe('cloudmap-azure-role.json');
  });

  it('is the one source: the printed text re-serialises the parsed document', () => {
    expect(JSON.parse(policies.azure.text)).toEqual(azureRoleDocument());
    expect(policies.azure.text.endsWith('\n')).toBe(true);
  });

  it('is reachable through policyFor and carries no violation', () => {
    expect(policyFor('azure')).toBe(policies.azure);
    const checked = policyTexts().find((entry) => entry.provider === 'azure');
    expect(checked?.violations).toEqual([]);
  });
});
