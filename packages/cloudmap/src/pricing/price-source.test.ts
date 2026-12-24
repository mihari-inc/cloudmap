// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import catalogueFile from './__fixtures__/prices-eu-west-1.json' with { type: 'json' };
import { catalogueSource, cachedPriceSource, loadAwsPricingClient, parsePriceCatalogue, priceKey } from './price-source.js';
import type { PriceQuery } from './price-source.js';

const query: PriceQuery = {
  vendor: 'aws',
  service: 'AmazonEC2',
  productFamily: 'Compute Instance',
  region: 'eu-west-1',
  purchaseOption: 'on_demand',
  unit: 'Hrs',
  attributes: { instanceType: 't3.medium', operatingSystem: 'Linux', tenancy: 'Shared', preInstalledSw: 'NA', capacitystatus: 'Used' },
};

describe('price source', () => {
  it('parses the recorded catalogue and refuses a malformed one', () => {
    const catalogue = parsePriceCatalogue(catalogueFile);
    expect(catalogue.currency).toBe('EUR');
    expect(catalogue.prices.length).toBe(13);
    expect(() => parsePriceCatalogue({ currency: 'EUR', prices: [{ amount: -1 }] })).toThrow();
  });

  it('answers a query from the catalogue, deterministically', async () => {
    const source = catalogueSource(parsePriceCatalogue(catalogueFile), { id: 'fixture' });
    const quote = await source.getPrice(query);
    expect(quote?.amount).toBe(0.0456);
    expect(quote?.currency).toBe('EUR');
    expect(quote?.confidence).toBe('static');
    expect(quote?.sourceId).toBe('fixture');
    expect(quote?.asOf).toBe('2026-09-01T00:00:00Z');
  });

  it('returns undefined rather than a guess when nothing matches', async () => {
    const source = catalogueSource(parsePriceCatalogue(catalogueFile), { id: 'fixture' });
    expect(await source.getPrice({ ...query, attributes: { ...query.attributes, instanceType: 'm7g.48xlarge' } })).toBeUndefined();
  });

  it('keys a query canonically, so attribute order cannot change the cache entry', () => {
    const swapped: PriceQuery = { ...query, attributes: { capacitystatus: 'Used', tenancy: 'Shared', preInstalledSw: 'NA', operatingSystem: 'Linux', instanceType: 't3.medium' } };
    expect(priceKey(swapped)).toBe(priceKey(query));
  });

  it('consults the fallback only on a cache miss', async () => {
    const asked: string[] = [];
    const fallback = {
      id: 'fallback',
      getPrice: async (q: PriceQuery) => {
        asked.push(q.attributes['instanceType'] ?? '');
        return await Promise.resolve({ amount: 1, currency: 'EUR' as const, unit: q.unit, confidence: 'live' as const, asOf: '2026-09-02T00:00:00Z', sourceId: 'fallback' });
      },
    };
    const source = cachedPriceSource({ cache: catalogueSource(parsePriceCatalogue(catalogueFile), { id: 'fixture' }), fallback });
    expect((await source.getPrice(query))?.sourceId).toBe('fixture');
    expect(asked).toEqual([]);
    expect((await source.getPrice({ ...query, attributes: { ...query.attributes, instanceType: 'c7i.large' } }))?.sourceId).toBe('fallback');
    expect(asked).toEqual(['c7i.large']);
  });

  it('reports the optional AWS client as missing instead of crashing', async () => {
    // @aws-sdk/client-pricing is an optional peer this repository never installs:
    // the failure must be a named capability error, not a resolution stack trace.
    await expect(loadAwsPricingClient()).rejects.toMatchObject({ code: 'E_PRICING_CLIENT_MISSING' });
  });
});
