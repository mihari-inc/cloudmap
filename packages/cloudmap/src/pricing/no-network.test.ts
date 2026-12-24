// SPDX-License-Identifier: MIT
/**
 * The whole `./pricing` subpath is offline. A pricing API call from an estimate
 * would turn a map render into a per-viewer vendor request, so the only network
 * path in this module is the CLI's explicit `price sync`, and it lives behind a
 * dynamic optional import that nothing here reaches on its own.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import catalogueFile from './__fixtures__/prices-eu-west-1.json' with { type: 'json' };
import { estimate } from './estimate.js';
import { catalogueSource, parsePriceCatalogue } from './price-source.js';

const here = new URL('.', import.meta.url).pathname;

const sources = (dir: string): readonly string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    // The test files themselves name the forbidden tokens, so only shipped sources are scanned.
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });

/** Anything that reaches the network, spelled as it would appear in source. */
const NETWORK_TOKENS = ['node:http', 'node:https', 'XMLHttpRequest', 'WebSocket', 'undici', 'axios'] as const;

describe('the pricing subpath makes no network call', () => {
  it('names no network module anywhere in its sources', () => {
    for (const file of sources(here)) {
      const text = readFileSync(file, 'utf8');
      for (const token of NETWORK_TOKENS) expect(text.includes(token), `${file} mentions ${token}`).toBe(false);
    }
  });

  it('calls fetch() nowhere outside the CLI-only AWS client path', () => {
    for (const file of sources(here)) {
      if (file.endsWith('price-source.ts')) continue;
      expect(/\bfetch\s*\(/.test(readFileSync(file, 'utf8')), `${file} calls fetch()`).toBe(false);
    }
  });

  describe('with every network primitive booby-trapped', () => {
    const realFetch = globalThis.fetch;
    beforeEach(() => {
      globalThis.fetch = (() => {
        throw new Error('the pricing subpath called fetch()');
      }) as typeof globalThis.fetch;
    });
    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    it('still estimates from the recorded catalogue', async () => {
      const source = catalogueSource(parsePriceCatalogue(catalogueFile), { id: 'fixture' });
      const result = await estimate({
        resource: { id: 'r1', provider: 'aws', kind: 'instance', scope: { region: 'eu-west-1' }, cost: { hints: { instanceType: 't3.medium' } } },
        source,
        currency: 'EUR',
      });
      expect(result.knownMonthly).toBeCloseTo(33.288, 6);
    });
  });
});
