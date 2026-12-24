// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { planRegions } from './regions.js';

const available = ['eu-west-1', 'us-east-1', 'ap-south-1', 'eu-central-1'];

describe('planRegions', () => {
  it('sorts the available regions so two runs visit them in the same order', () => {
    expect(planRegions({ available }).regions).toEqual(['ap-south-1', 'eu-central-1', 'eu-west-1', 'us-east-1']);
  });

  it('keeps only the requested regions', () => {
    expect(planRegions({ available, requested: ['us-east-1', 'eu-west-1'] }).regions).toEqual(['eu-west-1', 'us-east-1']);
  });

  it('reports a requested region the account cannot see instead of scanning it', () => {
    const plan = planRegions({ available, requested: ['eu-west-1', 'me-south-1'] });
    expect(plan.regions).toEqual(['eu-west-1']);
    expect(plan.unavailable).toEqual(['me-south-1']);
  });

  it('resumes after the last region a previous run finished', () => {
    expect(planRegions({ available, resumeAfter: 'eu-central-1' }).regions).toEqual(['eu-west-1', 'us-east-1']);
  });

  it('starts from the beginning when the resume point is no longer available', () => {
    expect(planRegions({ available, resumeAfter: 'gone-1' }).regions).toEqual([
      'ap-south-1',
      'eu-central-1',
      'eu-west-1',
      'us-east-1',
    ]);
  });

  it('bounds the loop and reports the remainder so the next run can resume', () => {
    const plan = planRegions({ available, maxRegions: 2 });
    expect(plan.regions).toEqual(['ap-south-1', 'eu-central-1']);
    expect(plan.truncated).toBe(true);
    expect(plan.resumeAfter).toBe('eu-central-1');
  });

  it('leaves resumeAfter undefined when the whole estate fits', () => {
    const plan = planRegions({ available, maxRegions: 10 });
    expect(plan.truncated).toBe(false);
    expect(plan.resumeAfter).toBeUndefined();
  });

  it('de-duplicates and ignores blank region names', () => {
    expect(planRegions({ available: ['eu-west-1', 'eu-west-1', ''] }).regions).toEqual(['eu-west-1']);
  });

  it('yields nothing when the account has no regions', () => {
    expect(planRegions({ available: [] })).toEqual({ regions: [], unavailable: [], truncated: false });
  });
});
