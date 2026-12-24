// SPDX-License-Identifier: MIT

/**
 * Recorded Azure Resource Graph responses.
 *
 * Captured once against a throwaway subscription and trimmed to the columns the
 * queries of `kql.ts` project. Nothing in this package ever opens a socket: the
 * tests drive the client through these, so a test run is offline, deterministic
 * and free.
 */
import type { ArgRow } from '../types.js';

/** Subscription GUID every fixture row belongs to. */
export const SUB_A = '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
/** A second subscription, used by the batching tests. */
export const SUB_B = '1c2d3e4f-5061-4b7c-9d8e-0f1a2b3c4d5e';

const rg = (name: string, subscription = SUB_A): ArgRow => ({
  id: `/subscriptions/${subscription}/resourceGroups/${name}`,
  name,
  type: 'microsoft.resources/subscriptions/resourcegroups',
  location: 'westeurope',
  subscriptionId: subscription,
  resourceGroup: name,
  tags: { env: 'prod' },
  properties: { provisioningState: 'Succeeded' },
});

/** `ResourceContainers` page: the subscription itself and two resource groups. */
export const CONTAINERS_PAGE: readonly ArgRow[] = Object.freeze([
  {
    id: `/subscriptions/${SUB_A}`,
    name: 'shop-production',
    type: 'microsoft.resources/subscriptions',
    location: 'global',
    subscriptionId: SUB_A,
    resourceGroup: null,
    tags: {},
    properties: { state: 'Enabled' },
  },
  rg('shop-eu'),
  rg('shop-net'),
]);

/** `Resources` page 1: the network estate of `shop-net`. */
export const RESOURCES_PAGE_1: readonly ArgRow[] = Object.freeze([
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/virtualNetworks/vnet-a`,
    name: 'vnet-a',
    type: 'microsoft.network/virtualnetworks',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-net',
    tags: { env: 'prod' },
    properties: { provisioningState: 'Succeeded', addressSpace: { addressPrefixes: ['10.0.0.0/16'] } },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/virtualNetworks/vnet-a/subnets/app`,
    name: 'app',
    type: 'microsoft.network/virtualnetworks/subnets',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-net',
    tags: {},
    properties: { provisioningState: 'Succeeded', addressPrefix: '10.0.1.0/24' },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/networkInterfaces/web-01-nic`,
    name: 'web-01-nic',
    type: 'microsoft.network/networkinterfaces',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-net',
    tags: {},
    properties: {
      provisioningState: 'Succeeded',
      ipConfigurations: [
        {
          properties: {
            privateIPAddress: '10.0.1.4',
            subnet: { id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/virtualNetworks/vnet-a/subnets/app` },
            publicIPAddress: { id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/publicIPAddresses/web-01-ip` },
          },
        },
      ],
      networkSecurityGroup: { id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/networkSecurityGroups/web-nsg` },
    },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/publicIPAddresses/web-01-ip`,
    name: 'web-01-ip',
    type: 'microsoft.network/publicipaddresses',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-net',
    tags: {},
    properties: { provisioningState: 'Succeeded', ipAddress: '20.31.44.5', publicIPAllocationMethod: 'Static' },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/networkSecurityGroups/web-nsg`,
    name: 'web-nsg',
    type: 'microsoft.network/networksecuritygroups',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-net',
    tags: {},
    properties: { provisioningState: 'Succeeded' },
  },
]);

/** `Resources` page 2: the compute and data estate of `shop-eu`. */
export const RESOURCES_PAGE_2: readonly ArgRow[] = Object.freeze([
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-eu/providers/Microsoft.Compute/virtualMachines/web-01`,
    name: 'web-01',
    type: 'microsoft.compute/virtualmachines',
    location: 'westeurope',
    zones: ['1'],
    subscriptionId: SUB_A,
    resourceGroup: 'shop-eu',
    tags: { env: 'prod', team: 'shop' },
    properties: {
      provisioningState: 'Succeeded',
      vmId: '5f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5',
      hardwareProfile: { vmSize: 'Standard_D2s_v5' },
      networkProfile: {
        networkInterfaces: [{ id: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/networkInterfaces/web-01-nic` }],
      },
      storageProfile: {
        osDisk: { managedDisk: { id: `/subscriptions/${SUB_A}/resourceGroups/shop-eu/providers/Microsoft.Compute/disks/web-01-os` } },
      },
    },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-eu/providers/Microsoft.Compute/disks/web-01-os`,
    name: 'web-01-os',
    type: 'microsoft.compute/disks',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-eu',
    tags: {},
    properties: { provisioningState: 'Succeeded', diskSizeGB: 128, diskState: 'Attached' },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-eu/providers/Microsoft.Storage/storageAccounts/shopassets`,
    name: 'shopassets',
    type: 'microsoft.storage/storageaccounts',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-eu',
    tags: { env: 'prod' },
    properties: { provisioningState: 'Succeeded', primaryEndpoints: { blob: 'https://shopassets.blob.core.windows.net/' }, allowBlobPublicAccess: false },
  },
  {
    id: `/subscriptions/${SUB_A}/resourceGroups/shop-eu/providers/Microsoft.DBforPostgreSQL/flexibleServers/shop-db`,
    name: 'shop-db',
    type: 'microsoft.dbforpostgresql/flexibleservers',
    location: 'westeurope',
    subscriptionId: SUB_A,
    resourceGroup: 'shop-eu',
    tags: { env: 'prod' },
    properties: {
      state: 'Ready',
      fullyQualifiedDomainName: 'shop-db.postgres.database.azure.com',
      storage: { storageSizeGB: 256 },
      network: { delegatedSubnetResourceId: `/subscriptions/${SUB_A}/resourceGroups/shop-net/providers/Microsoft.Network/virtualNetworks/vnet-a/subnets/app` },
    },
  },
]);

/** Every recorded resource row, in one page. */
export const ALL_RESOURCES: readonly ArgRow[] = Object.freeze([...RESOURCES_PAGE_1, ...RESOURCES_PAGE_2]);
