// SPDX-License-Identifier: MIT
import { policies } from '@mihari/cloudmap/policy';
import { describe, expect, it } from 'vitest';

import * as api from './index.js';
import { PROVIDER_ID, assertNoStaticCredentials, policy, provider } from './index.js';

/**
 * What `@mihari/cloudmap-cli` looks up on this module by name: `PROVIDER_ADAPTERS.aws`
 * and `PROVIDER_PROBES.aws` in its `agent/providers.ts`. Renaming either export
 * would leave `cloudmap discover aws` telling the operator this build ships no
 * adapter, which is why the names are asserted here rather than assumed.
 */
const CLI_ENTRY_POINTS = Object.freeze(['createAwsApi', 'scanAws', 'simulatePrincipalPolicy']);

describe('@mihari/cloudmap-aws', () => {
  it('declares the aws provider as available', () => {
    expect(PROVIDER_ID).toBe('aws');
    expect(provider).toEqual({ id: 'aws', status: 'available' });
    expect(Object.isFrozen(provider)).toBe(true);
  });

  it('re-exports the engine policy rather than restating it', () => {
    expect(policy()).toEqual([policies.aws]);
    expect(policy()[0]?.text).toBe(policies.aws.text);
  });

  it('exports the adapter and the probe the CLI resolves by name', () => {
    const surface = api as Readonly<Record<string, unknown>>;
    expect(CLI_ENTRY_POINTS.filter((name) => typeof surface[name] !== 'function')).toEqual([]);
  });

  it('refuses a static credential passed through its API', () => {
    expect(() => assertNoStaticCredentials({ accessKeyId: 'AKIA...', secretAccessKey: 's' })).toThrow(/ambient credential chain/);
    expect(() => assertNoStaticCredentials({ regions: ['eu-west-1'] })).not.toThrow();
  });
});
