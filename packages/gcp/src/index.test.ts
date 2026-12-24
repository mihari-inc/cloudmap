// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { PROVIDER_ID, SEARCH_PAGE_SIZE, buildSnapshot, createCaiSource, discover, provider } from './index.js';

describe('the package entry point', () => {
  it('describes the provider it ships', () => {
    expect(provider).toEqual({ id: 'gcp', status: 'available' });
    expect(Object.isFrozen(provider)).toBe(true);
    expect(PROVIDER_ID).toBe('gcp');
  });

  it('exports the discovery surface a collector needs', () => {
    expect(typeof discover).toBe('function');
    expect(typeof buildSnapshot).toBe('function');
    // `PROVIDER_ADAPTERS.gcp` in the CLI names this export; dropping it would
    // leave `cloudmap discover gcp` with nothing to build a source from.
    expect(typeof createCaiSource).toBe('function');
    expect(SEARCH_PAGE_SIZE).toBe(500);
  });
});
