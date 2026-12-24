// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { validateSnapshot } from '../model/snapshot.js';
import { importTerraform } from './detect.js';
import { GOLDEN_TAKEN_AT, loadTfFixture } from './testing.js';

/** The Azure estate fixture, imported through the tfstate v4 reader. */
const imported = async () => await importTerraform(loadTfFixture('azure-estate.tfstate.json'), { takenAt: GOLDEN_TAKEN_AT });

describe('an azurerm tfstate', () => {
  it('imports into a snapshot the engine validates', async () => {
    const { snapshot } = await imported();
    expect(() => validateSnapshot(snapshot)).not.toThrow();
    expect(snapshot.kind).toBe('declared');
  });

  it('resolves every azurerm_* row onto the Azure registry through the alias table', async () => {
    const { snapshot } = await imported();
    expect(snapshot.resources.filter((row) => row.provider !== 'azure').map((row) => row.type)).toEqual([]);
    expect(snapshot.resources.filter((row) => row.kind === 'unknown').map((row) => row.type)).toEqual([]);
  });

  it('gives the lower-cased ARM types the registry is keyed by', async () => {
    const { snapshot } = await imported();
    const byType = new Map(snapshot.resources.map((row) => [row.type, row]));
    expect(byType.get('microsoft.resources/subscriptions/resourcegroups')?.kind).toBe('resource_group');
    expect(byType.get('microsoft.network/virtualnetworks')?.kind).toBe('network');
    expect(byType.get('microsoft.network/virtualnetworks/subnets')?.kind).toBe('subnet');
    expect(byType.get('microsoft.network/networkinterfaces')?.kind).toBe('network_interface');
    expect(byType.get('microsoft.network/publicipaddresses')?.kind).toBe('ip_address');
    expect(byType.get('microsoft.network/networksecuritygroups')?.kind).toBe('security_group');
    expect(byType.get('microsoft.compute/virtualmachines')?.kind).toBe('instance');
    expect(byType.get('microsoft.storage/storageaccounts')?.kind).toBe('bucket');
    expect(byType.get('microsoft.dbforpostgresql/flexibleservers')?.kind).toBe('database');
    expect(byType.get('microsoft.containerservice/managedclusters')?.kind).toBe('container_cluster');
  });

  it('gives every row an icon, so an imported Azure estate draws no blank tile', async () => {
    const { snapshot } = await imported();
    for (const row of snapshot.resources) {
      expect(row.category, row.type).not.toBe('unknown');
    }
  });
});
