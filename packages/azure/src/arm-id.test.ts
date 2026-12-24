// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { managementGroupId, parseArmId, resourceGroupId, subscriptionId } from './arm-id.js';

describe('parseArmId', () => {
  it('splits a resource-group scoped resource into its containment path', () => {
    expect(parseArmId('/subscriptions/0b1c/resourceGroups/shop-eu/providers/Microsoft.Compute/virtualMachines/web-01')).toEqual({
      subscription: '0b1c',
      resourceGroup: 'shop-eu',
      type: 'microsoft.compute/virtualmachines',
      name: 'web-01',
      parent: '/subscriptions/0b1c/resourcegroups/shop-eu',
      normalised: '/subscriptions/0b1c/resourcegroups/shop-eu/providers/microsoft.compute/virtualmachines/web-01',
    });
  });

  it('nests a child resource under its parent resource, not under the resource group', () => {
    const parsed = parseArmId('/subscriptions/0b1c/resourceGroups/net/providers/Microsoft.Network/virtualNetworks/vnet-a/subnets/app');
    expect(parsed?.type).toBe('microsoft.network/virtualnetworks/subnets');
    expect(parsed?.name).toBe('app');
    expect(parsed?.parent).toBe('/subscriptions/0b1c/resourcegroups/net/providers/microsoft.network/virtualnetworks/vnet-a');
  });

  it('parses a resource group itself, whose parent is the subscription', () => {
    expect(parseArmId('/subscriptions/0b1c/resourceGroups/shop-eu')).toEqual({
      subscription: '0b1c',
      resourceGroup: 'shop-eu',
      type: 'microsoft.resources/subscriptions/resourcegroups',
      name: 'shop-eu',
      parent: '/subscriptions/0b1c',
      normalised: '/subscriptions/0b1c/resourcegroups/shop-eu',
    });
  });

  it('parses a subscription, whose parent is unknown until a management group says otherwise', () => {
    const parsed = parseArmId('/subscriptions/0b1c');
    expect(parsed?.type).toBe('microsoft.resources/subscriptions');
    expect(parsed?.parent).toBeNull();
  });

  it('parses a subscription-scoped resource that lives in no resource group', () => {
    const parsed = parseArmId('/subscriptions/0b1c/providers/Microsoft.Authorization/policyAssignments/deny-public');
    expect(parsed?.resourceGroup).toBeNull();
    expect(parsed?.parent).toBe('/subscriptions/0b1c');
  });

  it('parses a management group', () => {
    const parsed = parseArmId('/providers/Microsoft.Management/managementGroups/corp');
    expect(parsed?.type).toBe('microsoft.management/managementgroups');
    expect(parsed?.name).toBe('corp');
    expect(parsed?.subscription).toBe('');
    expect(parsed?.parent).toBeNull();
  });

  it('is case-insensitive on the segment keywords, as ARM ids are', () => {
    expect(parseArmId('/SUBSCRIPTIONS/0b1c/RESOURCEGROUPS/rg/PROVIDERS/Microsoft.Storage/storageAccounts/acct')?.resourceGroup).toBe('rg');
  });

  it('rejects a string that is not an ARM id', () => {
    expect(parseArmId('arn:aws:ec2:eu-west-1:1234:instance/i-1')).toBeUndefined();
    expect(parseArmId('')).toBeUndefined();
    expect(parseArmId('/subscriptions')).toBeUndefined();
  });

  it('rejects a provider path with a dangling type and no name', () => {
    expect(parseArmId('/subscriptions/0b1c/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines')).toBeUndefined();
  });
});

describe('scope id helpers', () => {
  it('builds the normalised container ids', () => {
    expect(subscriptionId('0B1C')).toBe('/subscriptions/0b1c');
    expect(resourceGroupId('0B1C', 'Shop-EU')).toBe('/subscriptions/0b1c/resourcegroups/shop-eu');
    expect(managementGroupId('Corp')).toBe('/providers/microsoft.management/managementgroups/corp');
  });
});
