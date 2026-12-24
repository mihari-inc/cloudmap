// SPDX-License-Identifier: MIT

/**
 * Conformance with the engine's `DiscoveryProvider` contract (03-ARCHITECTURE.md §3).
 *
 * The value below is built out of this package's **real** exports —
 * `PROVIDER_ID`, `createCollector`, `policy` — and is annotated
 * `: DiscoveryProvider`. That annotation is the test: if `Collector` stops
 * answering `describeScope()` with `{ scope, counts }`, if `snapshot()` stops
 * returning a `cloudmap.snapshot/v1` document, if `policy()` stops returning
 * `{ format, text }` rows, or if the engine tightens the contract, this file
 * stops compiling and `pnpm typecheck` fails. Nothing here contacts a cluster:
 * the source replays the hand-written objects of `__fixtures__/cluster.ts`.
 *
 * What it does **not** claim: `discover()` here takes one full snapshot and
 * yields it as a single batch, because that is what a coalescing informer store
 * holds. The contract's shape is satisfied, its streaming intent is not — see
 * the follow-up recorded with this change. `signal` is likewise accepted and
 * dropped: the collector's lifecycle is `start()`/`stop()`, not an
 * `AbortSignal`.
 */
import { assertDiscoveryProvider, isDiscoveryProvider } from '@mihari/cloudmap';
import type { Batch, DiscoveryProvider, ScopeDescription } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { clusterObjects } from './__fixtures__/cluster.js';
import type { KubeObject } from './api-types.js';
import { createCollector } from './collector.js';
import type { Collector, KubeSource } from './collector.js';
import { PROVIDER_ID, policy } from './index.js';

/** A source that replays hand-written objects: no cluster, no client library, no socket. */
const replaySource = (objects: readonly KubeObject[]): KubeSource => ({
  watch: async (resource, onEvent) => {
    for (const object of objects.filter((candidate) => candidate.kind === resource.kind)) onEvent({ type: 'ADDED', object });
    return { stop: (): void => {} };
  },
});

/**
 * This package, viewed through the engine's contract.
 *
 * @param collector - a started collector; opening and closing it stays the
 *   caller's business, exactly as `start()`/`stop()` say.
 * @returns a value the engine's structural validator accepts.
 */
const asDiscoveryProvider = (collector: Collector): DiscoveryProvider => ({
  id: PROVIDER_ID,
  describeScope: async (): Promise<ScopeDescription> => {
    const described = await collector.describeScope();
    // The cluster's identity *is* its `kube-system` UID; there is no second
    // principal to name, and a service-account name would not be one.
    return { scope: described.scope, counts: described.counts, identity: described.scope.externalId };
  },
  discover: async function* (): AsyncGenerator<Batch> {
    const snapshot = await collector.snapshot();
    yield { resources: snapshot.resources, relationships: snapshot.relationships, coverage: snapshot.coverage };
  },
  policy,
});

const started = async (): Promise<DiscoveryProvider> => {
  const collector = createCollector({
    source: replaySource(clusterObjects),
    name: 'shop-eu',
    observedAt: () => '2026-09-09T09:00:00.000Z',
  });
  await collector.start();
  return asDiscoveryProvider(collector);
};

describe('@mihari/cloudmap-k8s as a DiscoveryProvider', () => {
  it('satisfies the engine contract structurally', async () => {
    const provider = await started();
    expect(isDiscoveryProvider(provider)).toBe(true);
    expect(assertDiscoveryProvider(provider, '@mihari/cloudmap-k8s').id).toBe('kubernetes');
  });

  it('prints a policy in a format the contract names', async () => {
    const provider = await started();
    expect(provider.policy().map((entry) => entry.format)).toEqual(['rbac-yaml']);
    expect(provider.policy()[0]?.text).toContain('ClusterRole');
  });

  it('names the cluster and counts what it holds before normalising anything', async () => {
    const described = await (await started()).describeScope({ signal: AbortSignal.abort() });
    expect(described.scope.provider).toBe('kubernetes');
    expect(described.scope.externalId).toBe(described.identity);
    expect(described.counts?.['v1/Namespace']).toBe(3);
  });

  it('yields batches whose rows are the engine model, from hand-written objects only', async () => {
    const provider = await started();
    const batches: Batch[] = [];
    for await (const batch of provider.discover({ scope: 'self', signal: AbortSignal.abort() })) batches.push(batch);
    expect(batches.length).toBeGreaterThan(0);
    expect(batches.flatMap((batch) => batch.resources).every((resource) => resource.provider === 'kubernetes')).toBe(true);
    expect(batches.flatMap((batch) => batch.coverage).every((row) => row.provider === 'kubernetes')).toBe(true);
  });
});
