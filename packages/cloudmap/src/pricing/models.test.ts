// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { COST_MODELS, CostModelSchema, HOURS_PER_MONTH, costModelFor } from './models.js';

/** The seven services the phase commits to pricing deterministically. */
const REQUIRED_KINDS = ['instance', 'database', 'volume', 'load_balancer', 'nat_gateway', 'bucket', 'function'] as const;

describe('cost models', () => {
  it('assumes 730 hours in a month, and says so as a constant', () => {
    expect(HOURS_PER_MONTH).toBe(730);
  });

  it('ships a model for each of the seven committed kinds', () => {
    for (const kind of REQUIRED_KINDS) {
      const model = costModelFor({ provider: 'aws', kind });
      expect(model, `no cost model for aws ${kind}`).toBeDefined();
      expect(model?.components.length).toBeGreaterThan(0);
    }
  });

  it('every shipped model parses against the published schema', () => {
    for (const model of COST_MODELS) expect(() => CostModelSchema.parse(model)).not.toThrow();
  });

  it('every component declares a unit and a stable id', () => {
    const ids = COST_MODELS.flatMap((model) => model.components.map((component) => component.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const model of COST_MODELS) for (const component of model.components) expect(component.unit).toMatch(/\S/);
  });

  it('has no model for a kind it cannot price, rather than a zero', () => {
    expect(costModelFor({ provider: 'aws', kind: 'security_group' })).toBeUndefined();
    expect(costModelFor({ provider: 'kubernetes', kind: 'k8s_pod' })).toBeUndefined();
  });
});
