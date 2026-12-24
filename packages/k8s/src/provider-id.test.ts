// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { parseProviderId, regionOfZone } from './provider-id.js';

describe('parseProviderId', () => {
  it('parses the AWS zone form', () => {
    expect(parseProviderId('aws:///eu-west-1a/i-0abc123def456789a')).toEqual({
      cloud: 'aws',
      value: 'aws:///eu-west-1a/i-0abc123def456789a',
      instanceId: 'i-0abc123def456789a',
      zone: 'eu-west-1a',
      region: 'eu-west-1',
      akas: ['aws:///eu-west-1a/i-0abc123def456789a', 'i-0abc123def456789a'],
    });
  });

  it('parses the zone-less AWS form', () => {
    const parsed = parseProviderId('aws:////i-0abc123def456789a');
    expect(parsed?.instanceId).toBe('i-0abc123def456789a');
    expect(parsed?.zone).toBeUndefined();
    expect(parsed?.region).toBeUndefined();
  });

  it('parses the GCP form', () => {
    expect(parseProviderId('gce://shop-prod/europe-west1-b/gke-shop-pool-1-abc')).toMatchObject({
      cloud: 'gcp',
      project: 'shop-prod',
      zone: 'europe-west1-b',
      region: 'europe-west1',
      instanceId: 'gke-shop-pool-1-abc',
    });
  });

  it('parses the Azure scale-set form and lower-cases the ARM id', () => {
    const value =
      'azure:///subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/MC_shop/providers/Microsoft.Compute/virtualMachineScaleSets/aks-pool1/virtualMachines/3';
    const parsed = parseProviderId(value);
    expect(parsed?.cloud).toBe('azure');
    expect(parsed?.subscription).toBe('00000000-0000-0000-0000-000000000000');
    expect(parsed?.instanceId).toBe(
      '/subscriptions/00000000-0000-0000-0000-000000000000/resourcegroups/mc_shop/providers/microsoft.compute/virtualmachinescalesets/aks-pool1/virtualmachines/3',
    );
    expect(parsed?.akas).toContain(parsed?.instanceId);
  });

  it('never throws on garbage and keeps the raw value', () => {
    expect(parseProviderId('')).toBeUndefined();
    expect(parseProviderId('kind://podman/kind/kind-worker')).toMatchObject({ cloud: 'unknown' });
  });

  it('derives a region from a zone only when the zone looks like one', () => {
    expect(regionOfZone('eu-west-1a')).toBe('eu-west-1');
    expect(regionOfZone('europe-west1-b')).toBe('europe-west1');
    expect(regionOfZone('nodepool')).toBeUndefined();
  });
});
