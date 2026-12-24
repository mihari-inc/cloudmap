// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { EntityLink } from '../model/entity.js';
import type { SignalObservation } from './summarise.js';
import { SIGNAL_KINDS, signalCoverage, summariseSignalPresence } from './summarise.js';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbb';
const link = (resourceId: string, confidence: EntityLink['confidence'] = 'authoritative', rule = 'k8s.pod.uid'): EntityLink => ({ resourceId, confidence, rule });

describe('summariseSignalPresence', () => {
  it('lists the four signals of the coverage overlay', () => {
    expect(SIGNAL_KINDS).toEqual(['logs', 'traces', 'metrics', 'errors']);
  });

  it('returns an empty summary for no observations', () => {
    expect(summariseSignalPresence([])).toEqual({ byResource: {}, unlinked: { logs: 0, traces: 0, metrics: 0, errors: 0 } });
  });

  it('counts presence per linked resource id, never by entity name: two differently-named entities linked to one resource merge', () => {
    const observations: SignalObservation[] = [
      { signal: 'logs', links: [link(A)], count: 3 },
      { signal: 'logs', links: [link(A)], count: 2 },
      { signal: 'traces', links: [link(A), link(B)] },
    ];
    const summary = summariseSignalPresence(observations);
    expect(summary.byResource[A]).toEqual({ logs: { count: 5, confidence: 'authoritative' }, traces: { count: 1, confidence: 'authoritative' } });
    expect(summary.byResource[B]).toEqual({ traces: { count: 1, confidence: 'authoritative' } });
  });

  it('counts an observation with no link as unlinked for its signal (a name match is not a link)', () => {
    const summary = summariseSignalPresence([
      { signal: 'errors', links: [], count: 4 },
      { signal: 'errors', links: [] },
      { signal: 'metrics', links: [link(A)] },
    ]);
    expect(summary.unlinked).toEqual({ logs: 0, traces: 0, metrics: 0, errors: 5 });
    expect(Object.keys(summary.byResource)).toEqual([A]);
  });

  it('keeps the best confidence per resource and signal (declared > authoritative > inferred) and the latest lastSeenAt', () => {
    const summary = summariseSignalPresence([
      { signal: 'logs', links: [link(A, 'inferred', 'service.name')], lastSeenAt: '2026-09-13T10:00:00.000Z' },
      { signal: 'logs', links: [link(A, 'authoritative')], lastSeenAt: '2026-09-13T09:00:00.000Z' },
      { signal: 'logs', links: [link(A, 'declared', 'explicit')] },
      { signal: 'traces', links: [link(A, 'inferred', 'service.name')] },
    ]);
    expect(summary.byResource[A]?.logs).toEqual({ count: 3, confidence: 'declared', lastSeenAt: '2026-09-13T10:00:00.000Z' });
    expect(summary.byResource[A]?.traces).toEqual({ count: 1, confidence: 'inferred' });
  });

  it('ignores a non-positive or missing count as one observation and never mutates its input', () => {
    const observations: SignalObservation[] = [{ signal: 'logs', links: [link(A)], count: 0 }];
    const before = structuredClone(observations);
    expect(summariseSignalPresence(observations).byResource[A]?.logs?.count).toBe(1);
    expect(observations).toEqual(before);
  });
});

describe('signalCoverage', () => {
  const summary = summariseSignalPresence([
    { signal: 'logs', links: [link(A)] },
    { signal: 'traces', links: [link(A), link(B)] },
  ]);

  it('reports X / Y over the ids in scope, so the legend follows the current filter', () => {
    expect(signalCoverage(summary, [A, B], 'logs')).toEqual({ covered: 1, total: 2 });
    expect(signalCoverage(summary, [A, B], 'traces')).toEqual({ covered: 2, total: 2 });
    expect(signalCoverage(summary, [A, B], 'errors')).toEqual({ covered: 0, total: 2 });
    expect(signalCoverage(summary, [], 'logs')).toEqual({ covered: 0, total: 0 });
  });

  it('counts an id once even when listed twice', () => {
    expect(signalCoverage(summary, [A, A], 'logs')).toEqual({ covered: 1, total: 1 });
  });
});
