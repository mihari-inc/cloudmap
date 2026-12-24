// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../../errors.js';

import { AWS_BULK_ORIGIN, E_PRICE_SYNC_AWS, E_PRICE_SYNC_FULL_OFFER, awsFullOfferUrl, loadAwsBulkPrices } from './aws-bulk.js';
import { stubClient } from './__fixtures__/stub-client.js';
import type { StubReply } from './__fixtures__/stub-client.js';

const fixture = (name: string): string => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

const indexUrl = (service: string): string => `${AWS_BULK_ORIGIN}/offers/v1.0/aws/${service}/current/region_index.json`;
const csvUrl = (service: string, region: string): string => `${AWS_BULK_ORIGIN}/offers/v1.0/aws/${service}/current/${region}/index.csv`;

const ASOF = '2026-09-15T00:00:00Z';
const REGION = 'eu-west-1';
const SERVICES = ['AmazonEC2', 'AmazonS3'] as const;

/** The failure code of `run`, so a rejection is asserted without matching message text. */
const codeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
    return 'resolved';
  } catch (error) {
    return isCloudmapError(error) ? error.code : `unexpected ${String(error)}`;
  }
};

/** Serves the recorded index + CSV of both services, each with its own ETag. */
const recorded = (url: string): StubReply => {
  if (url === indexUrl('AmazonEC2')) return { headers: { etag: '"ec2-v1"' }, body: fixture('aws-AmazonEC2-region-index.json') };
  if (url === indexUrl('AmazonS3')) return { headers: { etag: '"s3-v1"' }, body: fixture('aws-AmazonS3-region-index.json') };
  if (url === csvUrl('AmazonEC2', REGION)) return { headers: { etag: '"ec2-csv-v1"' }, body: fixture('aws-AmazonEC2-eu-west-1.csv') };
  if (url === csvUrl('AmazonS3', REGION)) return { headers: { etag: '"s3-csv-v1"' }, body: fixture('aws-AmazonS3-eu-west-1.csv') };
  return { status: 404, body: '' };
};

describe('the AWS bulk price loader', () => {
  describe('never downloads the full offer file', () => {
    it('asks only for the region index and the per-region CSV of each service', async () => {
      const stub = stubClient(recorded);

      await loadAwsBulkPrices({ client: stub.client, region: REGION, services: SERVICES, asOf: ASOF });

      // AmazonEC2/current/index.json is 9,071,234,824 bytes: one request for it is the
      // whole bug this loader exists to avoid.
      expect(stub.countOf(awsFullOfferUrl('AmazonEC2'))).toBe(0);
      for (const url of stub.urls()) expect(url).not.toMatch(/\/current\/index\.(json|csv)$/);
      expect(stub.urls()).toStrictEqual([
        indexUrl('AmazonEC2'),
        csvUrl('AmazonEC2', REGION),
        indexUrl('AmazonS3'),
        csvUrl('AmazonS3', REGION),
      ]);
    });

    it('refuses a region index that steers it at the service-level offer file', async () => {
      const hostile = {
        publicationDate: '2026-09-01T00:00:00Z',
        offerCode: 'AmazonEC2',
        regions: { 'eu-west-1': { regionCode: 'eu-west-1', currentVersionUrl: '/offers/v1.0/aws/AmazonEC2/current/index.json' } },
      };
      const stub = stubClient((url) => (url === indexUrl('AmazonEC2') ? { headers: { etag: '"hostile"' }, json: hostile } : recorded(url)));

      expect(await codeOf(loadAwsBulkPrices({ client: stub.client, region: REGION, services: ['AmazonEC2'], asOf: ASOF }))).toBe(E_PRICE_SYNC_FULL_OFFER);
      expect(stub.countOf(awsFullOfferUrl('AmazonEC2'))).toBe(0);
    });
  });

  describe('its on-demand filter', () => {
    it('keeps only Linux / Shared / NA / Used on-demand compute rows', async () => {
      const stub = stubClient(recorded);

      const result = await loadAwsBulkPrices({ client: stub.client, region: REGION, services: SERVICES, asOf: ASOF });
      const compute = result.catalogue.prices.filter((entry) => entry.productFamily === 'Compute Instance');

      // The EC2 fixture holds 7 compute rows; five differ from the first only by OS,
      // tenancy, bundled software, capacity status or term, and must all fall away.
      expect(compute.map((entry) => entry.attributes['instanceType'])).toStrictEqual(['t3.medium', 'm5.large']);
      expect(compute[0]).toMatchObject({ vendor: 'aws', service: 'AmazonEC2', region: REGION, unit: 'Hrs', amount: 0.0456 });
      expect(compute[0]?.attributes).toStrictEqual({
        instanceType: 't3.medium',
        operatingSystem: 'Linux',
        tenancy: 'Shared',
        preInstalledSw: 'NA',
        capacitystatus: 'Used',
        usagetype: 'BoxUsage:t3.medium',
      });
      expect(result.catalogue.prices).toHaveLength(7);
      expect(result.catalogue.currency).toBe('USD');
    });

    it('strips the region prefix AWS puts on a usage type', async () => {
      const stub = stubClient(recorded);

      const result = await loadAwsBulkPrices({ client: stub.client, region: REGION, services: SERVICES, asOf: ASOF });
      const nat = result.catalogue.prices.filter((entry) => entry.productFamily === 'NAT Gateway');

      // The CSV says EUW1-NatGateway-Hours; a cost model asks for NatGateway-Hours.
      expect(nat.map((entry) => entry.attributes['usagetype'])).toStrictEqual(['NatGateway-Hours', 'NatGateway-Bytes']);
    });
  });

  describe('its per-service freshness', () => {
    it('dates every row by the publication date of ITS service file', async () => {
      const stub = stubClient(recorded);

      const result = await loadAwsBulkPrices({ client: stub.client, region: REGION, services: SERVICES, asOf: ASOF });
      const asOfByService = new Map(result.catalogue.prices.map((entry) => [entry.service, entry.asOf]));

      // AWS republishes each service independently: one global timestamp would date
      // the month-old S3 rows as if they had moved with today's EC2 file.
      expect(asOfByService.get('AmazonEC2')).toBe('2026-09-01T00:00:00Z');
      expect(asOfByService.get('AmazonS3')).toBe('2026-08-14T00:00:00Z');
    });

    it('keeps one ETag per service and does not re-fetch an unchanged one', async () => {
      const first = stubClient(recorded);
      const before = await loadAwsBulkPrices({ client: first.client, region: REGION, services: SERVICES, asOf: ASOF });

      expect(before.state.etags['AmazonEC2']?.index).toBe('"ec2-v1"');
      expect(before.state.etags['AmazonS3']?.index).toBe('"s3-v1"');

      // Second run: EC2 republished, S3 did not.
      const second = stubClient((url) => {
        if (url === indexUrl('AmazonS3')) return { status: 304, headers: { etag: '"s3-v1"' } };
        if (url === indexUrl('AmazonEC2')) return { headers: { etag: '"ec2-v2"' }, body: fixture('aws-AmazonEC2-region-index.json') };
        return recorded(url);
      });
      const after = await loadAwsBulkPrices({ client: second.client, region: REGION, services: SERVICES, asOf: ASOF, state: before.state });

      expect(second.calls()[0]?.headers['if-none-match']).toBe('"ec2-v1"');
      expect(second.calls()[1]?.headers['if-none-match']).toBe('"ec2-csv-v1"');
      expect(second.countOf(csvUrl('AmazonS3', REGION))).toBe(0);
      expect(second.countOf(csvUrl('AmazonEC2', REGION))).toBe(1);
      expect(after.unchanged).toStrictEqual(['AmazonS3']);
      expect(after.fresh).toStrictEqual(['AmazonEC2']);
      expect(after.catalogue.prices.every((entry) => entry.service !== 'AmazonS3')).toBe(true);
      expect(after.state.etags['AmazonS3']?.index).toBe('"s3-v1"');
      expect(after.state.etags['AmazonEC2']?.index).toBe('"ec2-v2"');
    });
  });

  describe('its verification', () => {
    it('rejects a CSV whose header is missing a column it must read', async () => {
      const stub = stubClient((url) =>
        url === csvUrl('AmazonEC2', REGION) ? { body: fixture('aws-AmazonEC2-eu-west-1-malformed.csv') } : recorded(url),
      );

      expect(await codeOf(loadAwsBulkPrices({ client: stub.client, region: REGION, services: ['AmazonEC2'], asOf: ASOF }))).toBe(E_PRICE_SYNC_AWS);
    });

    it('rejects the whole import rather than keeping the rows it had already read', async () => {
      const lines = fixture('aws-AmazonEC2-eu-west-1.csv').split('\n');
      // Line 12 is the m5.large row, kept by the filter and read AFTER t3.medium.
      const broken = [...lines.slice(0, 12), (lines[12] ?? '').replace('"0.1070000000"', '"not-a-number"'), ...lines.slice(13)].join('\n');
      const stub = stubClient((url) => (url === csvUrl('AmazonEC2', REGION) ? { body: broken } : recorded(url)));

      // t3.medium had already been read and accepted when m5.large failed. A
      // half-imported price list is worse than none, because it looks complete.
      expect(await codeOf(loadAwsBulkPrices({ client: stub.client, region: REGION, services: ['AmazonEC2'], asOf: ASOF }))).toBe(E_PRICE_SYNC_AWS);
    });
  });
});
