// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { importTerraform } from './detect.js';
import { GOLDEN_TAKEN_AT, loadTfFixture, readGolden } from './testing.js';

/** Every estate fixture and the golden it must reproduce byte for byte. */
const CASES = Object.freeze([
  { fixture: 'aws-estate.tfstate.json', golden: 'aws-estate.tfstate.golden.json' },
  { fixture: 'aws-estate.show-state.json', golden: 'aws-estate.show-state.golden.json' },
  { fixture: 'aws-estate.show-plan.json', golden: 'aws-estate.show-plan.golden.json' },
]);

describe('golden imports', () => {
  it.each(CASES)('reproduces $golden', async ({ fixture, golden }) => {
    const { snapshot, plan } = await importTerraform(loadTfFixture(fixture), { takenAt: GOLDEN_TAKEN_AT });
    const actual = JSON.parse(JSON.stringify({ snapshot, ...(plan === undefined ? {} : { plan }) })) as unknown;
    expect(actual).toEqual(readGolden(golden, actual));
  });

  it('is stable across two runs of the same input', async () => {
    const twice = await Promise.all(
      CASES.map(async ({ fixture }) => {
        const [a, b] = await Promise.all([
          importTerraform(loadTfFixture(fixture), { takenAt: GOLDEN_TAKEN_AT }),
          importTerraform(loadTfFixture(fixture), { takenAt: GOLDEN_TAKEN_AT }),
        ]);
        return JSON.stringify(a) === JSON.stringify(b);
      }),
    );
    expect(twice).toEqual([true, true, true]);
  });
});
