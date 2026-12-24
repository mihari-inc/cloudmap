// SPDX-License-Identifier: MIT

/**
 * The published service catalogue, and the promise FR-DIS-15 makes about it:
 * once a service has a handler, its `unsupported` coverage row of FR-DIS-04 is
 * gone from a real scan — not merely relabelled.
 */
import { describe, expect, it } from 'vitest';

import { LONGTAIL_ARNS, WHOLE_ESTATE_FIXTURE } from './__fixtures__/longtail.js';
import { SERVICE_KEYS } from './api/operations.js';
import { AWS_COVERAGE, awsCoverageCatalogue, awsCoverageOf } from './coverage.js';
import { scanAws } from './discover.js';
import { resolveAwsType } from './normalize/registry.js';
import { createRecordedApi } from './testing.js';

/** The ten services FR-DIS-04 listed as invisible until FR-DIS-15 shipped. */
const FR_DIS_15_SERVICES = Object.freeze([
  'efs',
  'fsx',
  'redshift',
  'opensearch',
  'kinesis',
  'eventbridge',
  'wafv2',
  'acm',
  'ecr',
  'directconnect',
]);

/** How `tag:GetResources` reports the same ten services; the ARN prefix is not the service key. */
const FR_DIS_15_ARN_SERVICES = Object.freeze([
  'elasticfilesystem',
  'fsx',
  'redshift',
  'es',
  'kinesis',
  'events',
  'wafv2',
  'acm',
  'ecr',
  'directconnect',
]);

const scan = () =>
  scanAws(createRecordedApi(WHOLE_ESTATE_FIXTURE), {
    regions: ['eu-west-1'],
    observedAt: '2026-09-09T00:00:00.000Z',
    paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  });

describe('the published AWS coverage catalogue', () => {
  it('has exactly one row per service key, so a new handler cannot forget its row', () => {
    expect(AWS_COVERAGE.map((entry) => entry.service).sort()).toEqual([...SERVICE_KEYS].sort());
  });

  it('is the sorted service list the app matrix consumes', () => {
    const catalogue = awsCoverageCatalogue();
    expect([...catalogue]).toEqual([...catalogue].sort());
    expect(new Set(catalogue).size).toBe(catalogue.length);
    expect(catalogue).toContain('efs');
  });

  it('names only types the registry knows, so a typo cannot reach the matrix', () => {
    const unknown = AWS_COVERAGE.flatMap((entry) =>
      entry.types.filter((type) => !resolveAwsType(type).known).map((type) => `${entry.service}: ${type}`),
    );
    expect(unknown).toEqual([]);
  });

  it('gives every FR-DIS-15 type a real kind, so none of them lands as a category glyph', () => {
    const covered = [...FR_DIS_15_SERVICES, 'rds', 'ec2'];
    const kindless = AWS_COVERAGE.filter((entry) => covered.includes(entry.service)).flatMap((entry) =>
      entry.types.filter((type) => resolveAwsType(type).kind === 'unknown').map((type) => `${entry.service}: ${type}`),
    );
    expect(kindless).toEqual([]);
  });

  it('gives a reason for every service that is not fully covered', () => {
    const silent = AWS_COVERAGE.filter((entry) => entry.support !== 'supported' && entry.note === undefined);
    expect(silent.map((entry) => entry.service)).toEqual([]);
  });

  it('lists the ten FR-DIS-15 services as covered, with the ARN prefix the tagging index uses', () => {
    for (const service of FR_DIS_15_SERVICES) {
      const entry = awsCoverageOf(service);
      expect(entry, service).toBeDefined();
      expect(entry?.support, service).not.toBe('unsupported');
      expect(entry?.types.length, service).toBeGreaterThan(0);
    }
    expect(FR_DIS_15_SERVICES.map((service) => awsCoverageOf(service)?.arnService)).toEqual(FR_DIS_15_ARN_SERVICES);
  });
});

describe('the FR-DIS-04 unsupported entries', () => {
  it('are gone for every service that now has a handler', async () => {
    const { snapshot } = await scan();
    const unsupported = snapshot.coverage.filter((row) => row.status === 'unsupported').map((row) => row.service);
    expect(unsupported.filter((service) => FR_DIS_15_ARN_SERVICES.includes(service))).toEqual([]);
  });

  it('leave no long-tail ARN on the map as an unknown node', async () => {
    const { snapshot } = await scan();
    const wanted = new Set<string>(Object.values(LONGTAIL_ARNS));
    const unknown = snapshot.resources
      .filter((resource) => resource.kind === 'unknown' && wanted.has(resource.nativeId))
      .map((resource) => resource.nativeId);
    expect(unknown).toEqual([]);
  });

  it('put every long-tail ARN on the map as a described node', async () => {
    const { snapshot } = await scan();
    const byNative = new Set(snapshot.resources.map((resource) => resource.nativeId));
    const missing = Object.values(LONGTAIL_ARNS).filter((arn) => !byNative.has(arn));
    expect(missing).toEqual([]);
  });
});
