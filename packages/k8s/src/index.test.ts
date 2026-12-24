// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import * as api from './index.js';

describe('@mihari/cloudmap-k8s public surface', () => {
  it('declares the kubernetes provider as available', () => {
    expect(api.PROVIDER_ID).toBe('kubernetes');
    expect(api.provider).toEqual({ id: 'kubernetes', status: 'available' });
    expect(Object.isFrozen(api.provider)).toBe(true);
  });

  it('exports the collector, the normaliser and the policy', () => {
    for (const name of ['createCollector', 'buildSnapshot', 'pruneObject', 'clusterIdentity', 'clusterRole', 'parseProviderId']) {
      expect(typeof (api as unknown as Record<string, unknown>)[name]).toBe('function');
    }
    expect(api.WATCHED_RESOURCES).toHaveLength(17);
  });

  it('exports the adapter the CLI looks up by name, and its permission probe', () => {
    // packages/cli/src/agent/providers.ts names both: PROVIDER_ADAPTERS.k8s
    // and PROVIDER_PROBES.k8s. A build missing either one cannot reach a live
    // cluster, and the CLI says which export is missing.
    expect(typeof api.createKubeSource).toBe('function');
    expect(typeof api.selfSubjectRulesReview).toBe('function');
    expect(typeof api.createWatcher).toBe('function');
  });

  it('never exposes a Kubernetes client: the source is a port the caller implements', () => {
    expect(Object.keys(api)).not.toContain('KubeConfig');
    expect(Object.keys(api)).not.toContain('createSdkClient');
    expect(Object.keys(api)).not.toContain('loadKubeConfig');
  });
});
