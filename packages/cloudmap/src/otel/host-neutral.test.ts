// SPDX-License-Identifier: MIT
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as otel from './index.js';

/**
 * Words of one host's private storage that must never reach the public `./otel`
 * surface: the inputs are described in OpenTelemetry terms only, and any
 * mapping from a host's own tables is that host's adapter.
 */
const HOST_PRIVATE_TOKENS = Object.freeze([
  'telemetry_logs',
  'telemetry_spans',
  'telemetry_metrics',
  'cloudmap_entity_links',
  'ClickHouse',
  'Mihari',
] as const);

const SELF = 'host-neutral.test.ts';
const sources = readdirSync(import.meta.dirname).filter((file) => file.endsWith('.ts') && file !== SELF);

describe('./otel is host-neutral', () => {
  it.each(sources)('%s names no host-private table, column or product', (file) => {
    const text = readFileSync(join(import.meta.dirname, file), 'utf8');
    expect(HOST_PRIVATE_TOKENS.filter((token) => text.includes(token))).toEqual([]);
  });

  it('exposes OTel-named inputs and adapters, never a storage row shape', () => {
    expect(typeof otel.entitiesFromLogRecord).toBe('function');
    expect(typeof otel.entitiesFromSpan).toBe('function');
    expect(typeof otel.ksmSampleFromMetric).toBe('function');
    expect('entitiesFromLogRow' in otel).toBe(false);
    expect('entitiesFromSpanRow' in otel).toBe(false);
    expect('ksmSampleFromMetricRow' in otel).toBe(false);
  });
});
