// SPDX-License-Identifier: MIT

/**
 * Conformance with the engine's `DiscoveryProvider` contract (03-ARCHITECTURE.md §3).
 *
 * The value below is built out of this package's **real** exports — `PROVIDER_ID`,
 * `scanAws`, `policy` — and is annotated `: DiscoveryProvider`. That annotation
 * is the test: if `scanAws` stops returning `{ snapshot, identity }`, if
 * `policy()` stops returning `{ format, text }` rows, if `ScanOptions` loses a
 * member `DiscoverOptions` maps onto, or if the engine tightens the contract,
 * this file stops compiling and `pnpm typecheck` fails. Nothing here reaches a
 * network: the API is `createRecordedApi`, the same replay harness the rest of
 * the suite uses.
 *
 * What it does **not** claim: `discover()` here materialises the whole estate
 * and then yields exactly one batch, because `scanAws` assembles a finished
 * snapshot. The contract's shape is satisfied, its streaming intent is not —
 * see the note in `discover.ts` and the follow-up recorded with this change.
 * `signal` is likewise accepted and dropped: `scanAws` has no cancellation
 * channel yet.
 */
import { assertDiscoveryProvider, isDiscoveryProvider } from '@mihari/cloudmap';
import type { Batch, DiscoverOptions, DiscoveryProvider, ScopeDescription } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { ESTATE_FIXTURE } from './__fixtures__/estate.js';
import type { AwsApi } from './api/operations.js';
import { scanAws } from './discover.js';
import type { ScanOptions } from './discover.js';
import { PROVIDER_ID, policy } from './index.js';
import { createRecordedApi } from './testing.js';

/** Everything of a `DiscoverOptions` that `ScanOptions` has a home for. */
const scanOptionsOf = (options: DiscoverOptions): ScanOptions => ({
  scope: options.scope,
  ...(options.regions === undefined ? {} : { regions: options.regions }),
  ...(options.services === undefined ? {} : { services: options.services }),
  ...(options.maxResources === undefined ? {} : { maxResources: options.maxResources }),
  ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
  ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
  observedAt: '2026-09-09T00:00:00.000Z',
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
});

/**
 * This package, viewed through the engine's contract.
 *
 * @param api - the AWS port; the adapter that binds it to the SDK is the
 *   provider's own business and never appears in this file.
 * @returns a value the engine's structural validator accepts.
 */
const asDiscoveryProvider = (api: AwsApi): DiscoveryProvider => ({
  id: PROVIDER_ID,
  describeScope: async (): Promise<ScopeDescription> => {
    // `maxResources: 0` is the preflight stop: identity, regions and the tag
    // index, then the scan refuses to list. It is the cheapest thing this
    // package can answer "what estate is this?" with today.
    const { snapshot, identity } = await scanAws(api, { ...scanOptionsOf({ scope: 'self', signal: AbortSignal.abort() }), maxResources: 0 });
    const scope = snapshot.scopes[0];
    if (scope === undefined) throw new Error('a scan always reports the account it ran in');
    return { scope, counts: snapshot.stats.byKind, identity };
  },
  discover: async function* (options: DiscoverOptions): AsyncGenerator<Batch> {
    const { snapshot } = await scanAws(api, scanOptionsOf(options));
    yield { resources: snapshot.resources, relationships: snapshot.relationships, coverage: snapshot.coverage };
  },
  policy,
});

const provider = (): DiscoveryProvider => asDiscoveryProvider(createRecordedApi(ESTATE_FIXTURE));

describe('@mihari/cloudmap-aws as a DiscoveryProvider', () => {
  it('satisfies the engine contract structurally', () => {
    expect(isDiscoveryProvider(provider())).toBe(true);
    expect(assertDiscoveryProvider(provider(), '@mihari/cloudmap-aws').id).toBe('aws');
  });

  it('prints a policy in a format the contract names', () => {
    expect(provider().policy().map((entry) => entry.format)).toEqual(['iam-json']);
    expect(provider().policy()[0]?.text).toContain('"Version"');
  });

  it('names the account and the principal before reading anything', async () => {
    const described = await provider().describeScope({ signal: AbortSignal.abort() });
    expect(described.scope).toEqual({ provider: 'aws', externalId: '123456789012', platform: 'aws' });
    expect(described.identity).toContain('arn:aws:');
  });

  it('yields batches whose rows are the engine model, from recorded responses only', async () => {
    const batches: Batch[] = [];
    for await (const batch of provider().discover({ scope: 'self', regions: ['eu-west-1'], signal: AbortSignal.abort() })) {
      batches.push(batch);
    }
    expect(batches.length).toBeGreaterThan(0);
    expect(batches.flatMap((batch) => batch.resources).every((resource) => resource.provider === 'aws')).toBe(true);
    expect(batches.flatMap((batch) => batch.coverage).every((row) => row.provider === 'aws')).toBe(true);
  });
});
