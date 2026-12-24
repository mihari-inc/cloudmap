// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import * as api from './index.js';

describe('@mihari/cloudmap root export', () => {
  it('exposes the frozen wire schema identifier', () => {
    expect(api.SNAPSHOT_SCHEMA).toBe('cloudmap.snapshot/v1');
  });

  it('re-exports the typed error base', () => {
    expect(typeof api.CloudmapError).toBe('function');
    expect(typeof api.isCloudmapError).toBe('function');
  });

  it('exposes the DiscoveryProvider contract of 03-ARCHITECTURE.md \u00a73', () => {
    expect(typeof api.checkDiscoveryProvider).toBe('function');
    expect(typeof api.isDiscoveryProvider).toBe('function');
    expect(typeof api.assertDiscoveryProvider).toBe('function');
    expect(api.E_PROVIDER_CONTRACT).toBe('E_PROVIDER_CONTRACT');
    expect(api.PROVIDER_CONTRACT_MEMBERS.required).toEqual(['describeScope', 'discover', 'policy']);
    expect(api.DISCOVERY_SCOPES).toEqual(['self', 'account']);
  });
});
