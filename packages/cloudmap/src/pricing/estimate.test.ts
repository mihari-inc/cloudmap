// SPDX-License-Identifier: MIT
import { beforeAll, describe, expect, it } from 'vitest';

import catalogueFile from './__fixtures__/prices-eu-west-1.json' with { type: 'json' };
import { ASSUMPTIONS, NOT_PRICED_TEXT, estimate, formatMonthly, priceQueries, rollUp } from './estimate.js';
import type { Estimate, PricedResource } from './estimate.js';
import { catalogueSource, parsePriceCatalogue } from './price-source.js';
import type { PriceSource } from './price-source.js';

let source: PriceSource;
beforeAll(() => {
  source = catalogueSource(parsePriceCatalogue(catalogueFile), { id: 'fixture' });
});

const region = 'eu-west-1';
const resource = (id: string, kind: string, hints: Record<string, string | number> = {}): PricedResource =>
  ({ id, provider: 'aws', kind, scope: { region }, cost: { hints } });

const run = async (r: PricedResource, extra: { readonly usage?: Readonly<Record<string, number>> } = {}): Promise<Estimate> =>
  await estimate({ resource: r, source, currency: 'EUR', ...extra });

const component = (result: Estimate, id: string) => {
  const found = result.components.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no component ${id} in ${result.components.map((c) => c.id).join(', ')}`);
  return found;
};

describe('estimate — deterministic list price per service', () => {
  it.each([
    ['instance', { instanceType: 't3.medium' }, 33.288, '≈ €33.29/mo (list)'],
    ['database', { instanceClass: 'db.t3.micro', engine: 'postgres', allocatedStorageGb: 20 }, 15.68, '≈ €15.68/mo (list)'],
    ['volume', { volumeType: 'gp3', sizeGb: 100 }, 9.28, '≈ €9.28/mo (list)'],
    ['load_balancer', { loadBalancerType: 'application' }, 19.71, '≈ €19.71/mo (list)'],
    ['nat_gateway', {}, 35.04, '≈ €35.04/mo (list)'],
    ['bucket', { storageGb: 120 }, 2.94, '≈ €2.94/mo (list)'],
  ])('prices %s from the recorded catalogue', async (kind, hints, monthly, label) => {
    const result = await run(resource(`r-${kind}`, kind, hints));
    expect(result.knownMonthly).toBeCloseTo(monthly, 6);
    expect(result.label).toBe(label);
    expect(result.currency).toBe('EUR');
  });

  it('is a breakdown, never one number', async () => {
    const result = await run(resource('r-db', 'database', { instanceClass: 'db.t3.micro', engine: 'postgres', allocatedStorageGb: 20 }));
    expect(result.components.length).toBeGreaterThan(1);
    const hours = component(result, 'rds.instance-hours');
    expect(hours.quantity).toBe(730);
    expect(hours.unit).toBe('Hrs');
    expect(hours.unitPrice).toBe(0.018);
    expect(hours.monthly).toBeCloseTo(13.14, 6);
    expect(hours.confidence).toBe('static');
    const storage = component(result, 'rds.storage');
    expect(storage.quantity).toBe(20);
    expect(storage.monthly).toBeCloseTo(2.54, 6);
  });

  it('prints its assumptions in every breakdown', async () => {
    for (const kind of ['instance', 'function', 'nat_gateway']) {
      const result = await run(resource(`r-${kind}`, kind, { instanceType: 't3.medium' }));
      expect(result.assumptions).toEqual(ASSUMPTIONS);
      expect(result.assumptions).toContain('730 hours per month');
      expect(result.assumptions.join(' ')).toMatch(/on-demand/);
      expect(result.assumptions.join(' ')).toMatch(/list price/);
      expect(result.assumptions.join(' ')).toMatch(/no committed-use or savings-plan discount/);
      expect(result.assumptions.join(' ')).toMatch(/no tax/);
    }
  });
});

describe('estimate — what it refuses to guess', () => {
  it('returns "depends on usage" and an editable default, never a number', async () => {
    const result = await run(resource('r-nat', 'nat_gateway'));
    const data = component(result, 'nat.data-processed');
    expect(data.confidence).toBe('usage');
    expect(data.monthly).toBeNull();
    expect(data.display).toBe('depends on usage');
    expect(data.usageDefault).toEqual({ quantity: 100, unit: 'GB', editable: true });
    // The list rate is a fact and may be shown; the monthly figure would be a guess.
    expect(data.unitPrice).toBe(0.048);
    expect(result.usageDependentCount).toBe(1);
  });

  it('never folds a usage component into the total', async () => {
    const result = await run(resource('r-nat', 'nat_gateway'));
    expect(result.knownMonthly).toBeCloseTo(35.04, 6);
    expect(result.components.some((c) => c.confidence === 'usage' && typeof c.monthly === 'number')).toBe(false);
  });

  it('says "depends on usage" for a resource whose every component is usage-dependent', async () => {
    const result = await run(resource('r-fn', 'function', { memoryMb: 512 }));
    expect(result.knownMonthly).toBe(0);
    expect(result.usageDependentCount).toBe(2);
    expect(result.label).toBe('depends on usage');
    expect(result.confidence).toBe('usage');
  });

  it('carries a real zero for a genuinely free component', async () => {
    const result = await run(resource('r-vol', 'volume', { volumeType: 'gp3', sizeGb: 100 }));
    const iops = component(result, 'ebs.baseline-iops');
    expect(iops.confidence).toBe('free');
    expect(iops.monthly).toBe(0);
    expect(iops.display).toBe('free');
  });

  it('counts what it could not price instead of dropping it', async () => {
    const result = await run(resource('r-ec2', 'instance', { instanceType: 'x9zz.nonexistent' }));
    const hours = component(result, 'ec2.instance-hours');
    expect(hours.monthly).toBeNull();
    expect(hours.confidence).toBeNull();
    expect(hours.display).toBe(NOT_PRICED_TEXT);
    expect(result.unpricedCount).toBe(1);
    expect(result.knownMonthly).toBe(0);
  });

  it('promotes a usage component to static when the operator types the quantity', async () => {
    const result = await run(resource('r-nat', 'nat_gateway'), { usage: { 'nat.data-processed': 250 } });
    const data = component(result, 'nat.data-processed');
    expect(data.confidence).toBe('static');
    expect(data.quantity).toBe(250);
    expect(data.monthly).toBeCloseTo(12, 6);
    expect(result.usageDependentCount).toBe(0);
    expect(result.knownMonthly).toBeCloseTo(47.04, 6);
  });
});

describe('roll-up', () => {
  it('sums the knowable components and keeps the unknowns as first-class counts', async () => {
    const estimates = await Promise.all([
      run(resource('r1', 'instance', { instanceType: 't3.medium' })),
      run(resource('r2', 'database', { instanceClass: 'db.t3.micro', engine: 'postgres', allocatedStorageGb: 20 })),
      run(resource('r3', 'volume', { volumeType: 'gp3', sizeGb: 100 })),
      run(resource('r4', 'load_balancer', { loadBalancerType: 'application' })),
      run(resource('r5', 'nat_gateway')),
      run(resource('r6', 'function', { memoryMb: 512 })),
    ]);
    const total = rollUp(estimates, { currency: 'EUR' });
    expect(total.knownMonthly).toBeCloseTo(112.998, 6);
    expect(total.label).toBe('≈ €113.00/mo (list)');
    expect(total.usageDependentCount).toBe(5);
    expect(total.unpricedCount).toBe(0);
    expect(total.resourceCount).toBe(6);
    expect(total.confidence).toBe('usage');
    expect(total.assumptions).toEqual(ASSUMPTIONS);
  });

  it('refuses to add two currencies', async () => {
    const one = await run(resource('r1', 'instance', { instanceType: 't3.medium' }));
    expect(() => rollUp([one, { ...one, currency: 'USD' }], { currency: 'EUR' })).toThrow(/currenc/i);
  });
});

describe('translating what the inventory says into what the price list sells', () => {
  it('maps the API engine name onto the price list vocabulary', async () => {
    const result = await run(resource('r-db', 'database', { instanceClass: 'db.t3.micro', engine: 'postgres', allocatedStorageGb: 20 }));
    expect(component(result, 'rds.instance-hours').monthly).toBeCloseTo(13.14, 6);
  });

  it('leaves an engine it has no translation for unpriced, never priced as its neighbour', async () => {
    const result = await run(resource('r-db', 'database', { instanceClass: 'db.t3.micro', engine: 'oracle-se2', allocatedStorageGb: 20 }));
    expect(component(result, 'rds.instance-hours').confidence).toBeNull();
    expect(result.unpricedCount).toBe(1);
  });

  it('assumes Single-AZ only when the inventory did not say', async () => {
    const single = await run(resource('r-db', 'database', { instanceClass: 'db.t3.micro', engine: 'postgres', multiAz: 'false' }));
    expect(component(single, 'rds.instance-hours').monthly).toBeCloseTo(13.14, 6);
    const multi = await run(resource('r-db', 'database', { instanceClass: 'db.t3.micro', engine: 'postgres', multiAz: 'true' }));
    expect(component(multi, 'rds.instance-hours').confidence).toBeNull();
  });
});

describe('priceQueries — what a sync would have to fetch', () => {
  it('enumerates the lookups of a resource, and nothing for a kind with no model', () => {
    const queries = priceQueries(resource('r-nat', 'nat_gateway'));
    expect(queries.map((q) => q.unit)).toEqual(['Hrs', 'GB']);
    expect(queries[0]?.region).toBe(region);
    expect(queries[0]?.purchaseOption).toBe('on_demand');
    expect(priceQueries(resource('r-sg', 'security_group'))).toEqual([]);
  });

  it('asks nothing for a free component, and nothing it lacks the hint for', () => {
    // gp3 baseline IOPS are free: no catalogue row exists, so no question is asked.
    expect(priceQueries(resource('r-vol', 'volume', { volumeType: 'gp3', sizeGb: 10 })).map((q) => q.unit)).toEqual(['GB-Mo']);
    expect(priceQueries(resource('r-vol', 'volume', {}))).toEqual([]);
  });
});

describe('formatting', () => {
  it('always marks the figure as a list price and never rounds a cent away silently', () => {
    expect(formatMonthly(113, 'EUR')).toBe('≈ €113.00/mo (list)');
    expect(formatMonthly(0.004, 'EUR')).toBe('≈ €0.00/mo (list)');
    expect(formatMonthly(33.288, 'USD')).toBe('≈ $33.29/mo (list)');
  });
});
