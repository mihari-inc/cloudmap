// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../../errors.js';

import { E_PRICE_SYNC_GCP, GCP_CATALOG_ENDPOINT, GCP_PRICED_SERVICES, loadGcpCatalogPrices } from './gcp-catalog.js';
import { stubClient } from './__fixtures__/stub-client.js';
import type { StubReply } from './__fixtures__/stub-client.js';

const fixture = (name: string): string => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

const ASOF = '2026-09-17T00:00:00Z';
const REGION = 'europe-west1';
const KEY = 'test-api-key';
const COMPUTE = '6F81-5844-456A';
const CLOUD_SQL = '9662-B51E-5089';

/** Routes a request to the recorded page it would have been answered with. */
const route = (url: string): StubReply => {
  if (url.includes('/skus?')) {
    if (url.includes(`/services/${COMPUTE}/`)) {
      return { body: fixture(url.includes('COMPUTE-PAGE-2') ? 'gcp-skus-compute-page-2.json' : 'gcp-skus-compute-page-1.json') };
    }
    if (url.includes(`/services/${CLOUD_SQL}/`)) return { body: fixture('gcp-skus-cloudsql.json') };
    return { body: fixture('gcp-skus-cloudstorage.json') };
  }
  return { body: fixture(url.includes('SERVICES-PAGE-2') ? 'gcp-services-page-2.json' : 'gcp-services-page-1.json') };
};

const codeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
    return 'resolved';
  } catch (error) {
    return isCloudmapError(error) ? error.code : `unexpected ${String(error)}`;
  }
};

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

const load = async (client: ReturnType<typeof stubClient>['client'], overrides: Record<string, unknown> = {}) =>
  await loadGcpCatalogPrices({ client, region: REGION, asOf: ASOF, apiKey: KEY, sleep: async () => {}, ...overrides });

describe('the GCP Cloud Billing Catalog loader', () => {
  describe('without a credential', () => {
    it('answers no rows instead of throwing, and opens no connection at all', async () => {
      const stub = stubClient(route);

      const result = await loadGcpCatalogPrices({ client: stub.client, region: REGION, asOf: ASOF, sleep: async () => {} });

      // The cron calls this for every GCP region in the fleet. An unconfigured
      // credential is a deployment fact, not a vendor outage: throwing here
      // would cost every OTHER vendor its sync for the week.
      expect(result.credential).toBe('none');
      expect(result.catalogue.prices).toStrictEqual([]);
      expect(result.pages).toBe(0);
      expect(stub.urls()).toStrictEqual([]);
    });
  });

  describe('its credential', () => {
    it('sends an API key as the query parameter the API documents', async () => {
      const stub = stubClient(route);

      await load(stub.client);

      const first = stub.urls()[0] ?? '';
      expect(first.startsWith(`${GCP_CATALOG_ENDPOINT}/services`)).toBe(true);
      expect(first).toContain(`key=${KEY}`);
    });

    it('prefers an access token, and then the key is in no URL at all', async () => {
      const stub = stubClient(route);

      const result = await loadGcpCatalogPrices({
        client: stub.client,
        region: REGION,
        asOf: ASOF,
        apiKey: KEY,
        accessToken: 'ya29.token',
        sleep: async () => {},
      });

      expect(result.credential).toBe('access-token');
      // A query string reaches proxy logs; a header does not. When both are
      // configured the header wins, and no URL may carry the key.
      expect(stub.urls().some((url) => url.includes(KEY))).toBe(false);
      expect(stub.calls()[0]?.headers['authorization']).toBe('Bearer ya29.token');
    });
  });

  describe('which services it reads', () => {
    it('pages the service list and asks only about the ones it prices', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);

      expect(result.services).toStrictEqual([...GCP_PRICED_SERVICES]);
      // Cloud Translation is in the catalogue and has no cost model, so asking
      // for its SKUs would download a service nothing can draw.
      expect(stub.urls().some((url) => url.includes('/services/CCD8-9BF1-090E/'))).toBe(false);
      expect(stub.urls().filter((url) => url.includes('/skus?'))).toHaveLength(4);
    });
  });

  describe('its mapping', () => {
    it('reads units + nanos into one amount, in the currency the vendor published', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);
      const core = result.catalogue.prices.find((entry) => entry.attributes['skuId'] === '2E27-4F75-95CD');

      expect(result.catalogue.currency).toBe('USD');
      expect(core).toMatchObject({
        vendor: 'gcp',
        service: 'Compute Engine',
        productFamily: 'Compute',
        region: REGION,
        unit: 'h',
        purchaseOption: 'on_demand',
        // 0 units + 31 611 000 nanos. Not rounded, not converted.
        amount: 0.031611,
        asOf: '2026-08-01T00:00:00Z',
      });
      expect(core?.attributes['resourceGroup']).toBe('N2Standard');
    });

    it('takes the price in force, not the first one the SKU ever had', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);
      const core = result.catalogue.prices.find((entry) => entry.attributes['skuId'] === '2E27-4F75-95CD');

      // The SKU carries 2025's 0.029 and 2026's 0.031611. Quoting the older one
      // would understate every N2 core in the estate.
      expect(core?.amount).toBe(0.031611);
    });

    it('keeps every service family, so a volume and a database are catalogued too', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);

      expect(
        result.catalogue.prices.map((entry) => `${entry.service}/${entry.productFamily}/${entry.unit}`).sort(),
      ).toStrictEqual([
        'Cloud SQL/ApplicationServices/h',
        'Cloud Storage/Storage/GiBy.mo',
        'Compute Engine/Compute/GiBy.h',
        'Compute Engine/Compute/h',
        'Compute Engine/Storage/GiBy.mo',
      ]);
    });
  });

  describe('what it refuses to import', () => {
    it('drops the same machine sold at another risk, and every commitment', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);

      // Preemptible is the same core at a price that assumes it can be taken
      // away; Commit1Yr prices a commitment no inventory can observe.
      for (const entry of result.catalogue.prices) {
        expect(entry.attributes['usageType']).toBe('OnDemand');
      }
      expect(result.catalogue.prices.some((entry) => entry.attributes['skuId'] === '1A1A-2B2B-3C3C')).toBe(false);
      expect(result.catalogue.prices.some((entry) => entry.attributes['skuId'] === '4D4D-5E5E-6F6F')).toBe(false);
    });

    it('drops a SKU sold in another region, and one sold nowhere in particular', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);

      for (const entry of result.catalogue.prices) expect(entry.region).toBe(REGION);
      // `global` is not this region: storing it here would re-store the same
      // row for every region the fleet has and call each one regional.
      expect(result.catalogue.prices.some((entry) => entry.attributes['skuId'] === 'AAAA-BBBB-CCCC')).toBe(false);
    });

    it('drops a SKU whose cheapest tier starts above zero rather than quoting a tier nobody reaches', async () => {
      const stub = stubClient(route);

      const result = await load(stub.client);

      expect(result.catalogue.prices.some((entry) => entry.attributes['skuId'] === 'DDDD-EEEE-FFFF')).toBe(false);
      expect(result.skus).toBe(10);
      expect(result.excluded).toBe(5);
      expect(result.catalogue.prices).toHaveLength(5);
    });
  });

  describe('its currency rule', () => {
    it('refuses a row the vendor itself converted, rather than storing an FX rate', async () => {
      const stub = stubClient((url) => {
        const reply = route(url);
        return url.includes(`/services/${COMPUTE}/`) && !url.includes('COMPUTE-PAGE-2')
          ? { body: (reply.body ?? '').replaceAll('"currencyConversionRate": 1', '"currencyConversionRate": 0.92') }
          : reply;
      });

      // An exchange rate is a second external dependency that is wrong the
      // moment it is stored, and `rollUp` throws on a mixed catalogue.
      expect(await codeOf(load(stub.client))).toBe(E_PRICE_SYNC_GCP);
    });

    it('refuses a catalogue answered in two currencies', async () => {
      const stub = stubClient((url) =>
        url.includes(`/services/${CLOUD_SQL}/`)
          ? { body: fixture('gcp-skus-cloudsql.json').replace('"currencyCode": "USD"', '"currencyCode": "EUR"') }
          : route(url),
      );

      expect(await codeOf(load(stub.client))).toBe(E_PRICE_SYNC_GCP);
    });
  });

  describe('its verification', () => {
    it('rejects a page that fails its shape check, importing nothing', async () => {
      const stub = stubClient((url) => (url.includes('COMPUTE-PAGE-2') ? { body: fixture('gcp-skus-malformed.json') } : route(url)));

      // The first compute page parsed cleanly; the import is still refused
      // whole, because a half-imported price list looks complete.
      expect(await codeOf(load(stub.client))).toBe(E_PRICE_SYNC_GCP);
    });

    it('refuses a page token it has already followed', async () => {
      const stub = stubClient((url) => ({
        body: (route(url).body ?? '').replace('"nextPageToken": ""', '"nextPageToken": "SERVICES-PAGE-2"'),
      }));

      expect(await codeOf(load(stub.client))).toBe(E_PRICE_SYNC_GCP);
    });
  });

  describe('against the quota', () => {
    it('backs off on 429 and still completes', async () => {
      const clock = recorder();
      const stub = stubClient((url, attempt) => (url.includes('/skus?') && attempt === 0 ? { status: 429, headers: { 'retry-after': '1' } } : route(url)));

      const result = await load(stub.client, { sleep: clock.sleep });

      expect(clock.slept).toContain(1000);
      expect(result.catalogue.prices).toHaveLength(5);
    });

    it('gives up rather than hammering an endpoint that never yields', async () => {
      const clock = recorder();
      const stub = stubClient(() => ({ status: 429, headers: { 'retry-after': '2' } }));

      expect(await codeOf(load(stub.client, { sleep: clock.sleep, maxAttempts: 3 }))).toBe(E_PRICE_SYNC_GCP);
      expect(stub.urls()).toHaveLength(3);
    });

    it('paces successive pages instead of discovering the limit', async () => {
      const clock = recorder();
      const stub = stubClient(route);

      const result = await load(stub.client, { sleep: clock.sleep, minIntervalMs: 200 });

      expect(result.pages).toBe(6);
      expect(clock.slept).toStrictEqual([200, 200, 200, 200, 200]);
    });
  });
});
