// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../../errors.js';

import { AZURE_RETAIL_ENDPOINT, E_PRICE_SYNC_AZURE, loadAzureRetailPrices } from './azure-retail.js';
import { stubClient } from './__fixtures__/stub-client.js';
import type { StubReply } from './__fixtures__/stub-client.js';

interface AzureFixtureItem {
  readonly armSkuName?: string;
  readonly skuName: string;
}

const fixture = (name: string): string => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');
const itemsOf = (name: string): readonly AzureFixtureItem[] => (JSON.parse(fixture(name)) as { readonly Items: readonly AzureFixtureItem[] }).Items;

const PAGE_2 = 'https://prices.azure.com/api/retail/prices?api-version=2023-01-01-preview&$skip=100';
const ASOF = '2026-09-15T00:00:00Z';
const REGION = 'westeurope';

const codeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
    return 'resolved';
  } catch (error) {
    return isCloudmapError(error) ? error.code : `unexpected ${String(error)}`;
  }
};

const recorded = (url: string): StubReply =>
  url === PAGE_2 ? { body: fixture('azure-westeurope-page-2.json') } : { body: fixture('azure-westeurope-page-1.json') };

/** Collects what the loader would have waited for, so no test spends the wall clock. */
const recorder = (): { readonly slept: number[]; readonly sleep: (ms: number) => Promise<void> } => {
  const slept: number[] = [];
  return {
    slept,
    sleep: async (ms: number) => {
      slept.push(ms);
      await Promise.resolve();
    },
  };
};

describe('the Azure retail price loader', () => {
  describe('against the rate limit', () => {
    it('backs off on 429 and still completes', async () => {
      const clock = recorder();
      // The API is unauthenticated and rate-limited to roughly 2 requests a second.
      const stub = stubClient((url, attempt) =>
        url !== PAGE_2 && attempt === 0 ? { status: 429, headers: { 'retry-after': '1' } } : recorded(url),
      );

      const result = await loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: clock.sleep });

      expect(stub.urls()).toHaveLength(3);
      expect(clock.slept).toContain(1000);
      expect(result.pages).toBe(2);
      expect(result.catalogue.prices).toHaveLength(5);
    });

    it('gives up rather than hammering an endpoint that never yields', async () => {
      const clock = recorder();
      const stub = stubClient(() => ({ status: 429, headers: { 'retry-after': '2' } }));

      expect(
        await codeOf(loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: clock.sleep, maxAttempts: 3 })),
      ).toBe(E_PRICE_SYNC_AZURE);
      expect(stub.urls()).toHaveLength(3);
    });

    it('spaces successive page requests so it stays under two a second', async () => {
      const clock = recorder();
      const stub = stubClient(recorded);

      await loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: clock.sleep });

      expect(clock.slept).toStrictEqual([500]);
    });
  });

  describe('its Spot and Low Priority filter', () => {
    it('never lets a Spot or Low Priority meter reach the output', async () => {
      const stub = stubClient(recorded);
      const before = itemsOf('azure-westeurope-page-1.json').filter((item) => item.armSkuName === 'Standard_D2s_v3');

      const result = await loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} });
      const after = result.catalogue.prices.filter((entry) => entry.attributes['armSkuName'] === 'Standard_D2s_v3');

      // One VM size, published four times: on demand, Spot, Low Priority and a
      // reservation. Keeping them all would count Standard_D2s_v3 four times over.
      expect(before).toHaveLength(4);
      expect(after).toHaveLength(1);
      expect(after[0]?.amount).toBe(0.096);
      for (const entry of result.catalogue.prices) {
        expect(`${entry.attributes['skuName'] ?? ''} ${entry.attributes['meterName'] ?? ''}`).not.toMatch(/spot|low priority/i);
      }
      expect(result.excluded).toBe(3);
    });
  });

  describe('its mapping', () => {
    it('is natively EUR and needs no conversion', async () => {
      const stub = stubClient(recorded);

      const result = await loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} });

      expect(result.catalogue.currency).toBe('EUR');
      expect(result.catalogue.prices[0]).toMatchObject({
        vendor: 'azure',
        service: 'Virtual Machines',
        productFamily: 'Compute',
        region: REGION,
        unit: 'Hour',
        amount: 0.096,
        asOf: '2026-08-01T00:00:00Z',
      });
    });

    it('divides out the tier quantity Azure folds into a unit of measure', async () => {
      const stub = stubClient(recorded);

      const result = await loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} });
      const backup = result.catalogue.prices.find((entry) => entry.attributes['meterName'] === 'Backup Storage LRS Data Stored');

      // "10 GB/Month" at 0.95 is 0.095 per GB-month; storing it as 0.95 would be a
      // tenfold overstatement of every backup line.
      expect(backup).toMatchObject({ unit: 'GB/Month', amount: 0.095 });
    });
  });

  describe('its verification', () => {
    it('rejects a page that fails its shape check, importing nothing', async () => {
      const stub = stubClient((url) => (url === PAGE_2 ? { body: fixture('azure-westeurope-malformed.json') } : recorded(url)));

      // Page 1 parsed cleanly; the import is still refused whole.
      expect(
        await codeOf(loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} })),
      ).toBe(E_PRICE_SYNC_AZURE);
    });

    it('rejects a page answered in another currency', async () => {
      const stub = stubClient(() => ({ body: fixture('azure-westeurope-page-1.json').replace('"BillingCurrency": "EUR"', '"BillingCurrency": "USD"') }));

      expect(
        await codeOf(loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} })),
      ).toBe(E_PRICE_SYNC_AZURE);
    });

    it('asks the endpoint for EUR and for one region', async () => {
      const stub = stubClient(recorded);

      await loadAzureRetailPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} });

      const first = stub.urls()[0] ?? '';
      expect(first.startsWith(AZURE_RETAIL_ENDPOINT)).toBe(true);
      expect(decodeURIComponent(first)).toContain("armRegionName eq 'westeurope'");
      expect(decodeURIComponent(first)).toContain("currencyCode='EUR'");
    });
  });
});
