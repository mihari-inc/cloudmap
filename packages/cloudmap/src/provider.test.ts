// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CloudmapError } from './errors.js';
import {
  E_PROVIDER_CONTRACT,
  PROVIDER_CONTRACT_MEMBERS,
  assertDiscoveryProvider,
  checkDiscoveryProvider,
  isDiscoveryProvider,
} from './provider.js';
import type { Batch, DiscoverOptions, DiscoveryProvider, ScopeDescription } from './provider.js';

const emptyBatch: Batch = { resources: [], relationships: [], coverage: [] };

const scope: ScopeDescription = {
  scope: { provider: 'aws', externalId: '123456789012' },
  counts: { 'AWS::EC2::Instance': 2 },
  identity: 'arn:aws:iam::123456789012:role/cloudmap',
};

/** The smallest object that satisfies the contract of 03-ARCHITECTURE.md §3. */
const minimal = (): DiscoveryProvider => ({
  id: 'aws',
  describeScope: () => Promise.resolve(scope),
  discover: async function* (): AsyncGenerator<Batch> {
    yield emptyBatch;
  },
  policy: () => [{ format: 'iam-json', text: '{}' }],
});

describe('DiscoveryProvider contract', () => {
  it('names the members it requires and the ones it allows', () => {
    expect(PROVIDER_CONTRACT_MEMBERS.required).toEqual(['describeScope', 'discover', 'policy']);
    expect(PROVIDER_CONTRACT_MEMBERS.optional).toEqual(['selfCheck']);
  });

  it('accepts a provider that implements every required member', () => {
    expect(isDiscoveryProvider(minimal())).toBe(true);
    expect(checkDiscoveryProvider(minimal())).toEqual({ ok: true, problems: [] });
  });

  it('accepts the optional selfCheck when it is a function', () => {
    const provider: DiscoveryProvider = {
      ...minimal(),
      selfCheck: () => Promise.resolve({ ok: true, excessWrites: [] }),
    };
    expect(isDiscoveryProvider(provider)).toBe(true);
  });

  it('reports every missing member at once rather than the first', () => {
    const result = checkDiscoveryProvider({ id: 'aws' });
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      'describeScope is not a function',
      'discover is not a function',
      'policy is not a function',
    ]);
  });

  it('rejects an id that is not a provider of the v1 contract', () => {
    const result = checkDiscoveryProvider({ ...minimal(), id: 'oracle' });
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['id "oracle" is not one of aws, azure, gcp, kubernetes, terraform']);
  });

  it('rejects a selfCheck that is present but not callable', () => {
    const result = checkDiscoveryProvider({ ...minimal(), selfCheck: 'yes' });
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['selfCheck is present but is not a function']);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'aws'],
    ['an array', []],
  ])('rejects %s', (_label, value) => {
    const result = checkDiscoveryProvider(value);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['not an object']);
  });

  it('narrows the type when it accepts a value', () => {
    const value: unknown = minimal();
    expect(isDiscoveryProvider(value) && value.id).toBe('aws');
  });
});

describe('assertDiscoveryProvider', () => {
  it('returns the value it accepted, unchanged', () => {
    const provider = minimal();
    expect(assertDiscoveryProvider(provider)).toBe(provider);
  });

  it('throws a coded CloudmapError naming every problem and the label', () => {
    expect.assertions(3);
    try {
      assertDiscoveryProvider({ id: 'aws' }, '@mihari/cloudmap-aws');
    } catch (error) {
      expect(error).toBeInstanceOf(CloudmapError);
      expect((error as CloudmapError).code).toBe(E_PROVIDER_CONTRACT);
      expect((error as CloudmapError).message).toContain(
        '@mihari/cloudmap-aws does not satisfy DiscoveryProvider: describeScope is not a function; discover is not a function; policy is not a function',
      );
    }
  });
});

describe('discover()', () => {
  it('is consumed as an AsyncIterable of batches, not as one materialised estate', async () => {
    const seen: Batch[] = [];
    const options: DiscoverOptions = { scope: 'self', signal: AbortSignal.abort() };
    for await (const batch of minimal().discover(options)) seen.push(batch);
    expect(seen).toEqual([emptyBatch]);
  });
});
