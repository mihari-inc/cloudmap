// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import * as otel from './index.js';

describe('./otel barrel', () => {
  it('exports the builders, the batch linker and the summariser', () => {
    expect(typeof otel.entitiesFromAttrs).toBe('function');
    expect(typeof otel.entitiesFromLogRecord).toBe('function');
    expect(typeof otel.entitiesFromSpan).toBe('function');
    expect(typeof otel.linkEntities).toBe('function');
    expect(typeof otel.entityKey).toBe('function');
    expect(typeof otel.summariseSignalPresence).toBe('function');
    expect(typeof otel.signalCoverage).toBe('function');
    expect(typeof otel.serviceCallsFromSpans).toBe('function');
    expect(typeof otel.inferServiceEdges).toBe('function');
    expect(typeof otel.serviceResolverFrom).toBe('function');
    expect(typeof otel.buildKsmTree).toBe('function');
    expect(typeof otel.ksmSampleFromMetric).toBe('function');
    expect(typeof otel.parseNodeProviderId).toBe('function');
    expect(otel.SIGNAL_KINDS).toEqual(['logs', 'traces', 'metrics', 'errors']);
    expect(Object.isFrozen(otel.ENTITY_ATTRS)).toBe(true);
  });

  it('pulls in no layout, render or protocol code', () => {
    expect('layout' in otel).toBe(false);
    expect('renderSvg' in otel).toBe(false);
    expect('sign' in otel).toBe(false);
  });
});
