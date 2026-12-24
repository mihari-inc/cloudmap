// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises';

import { validateSnapshot, verifySnapshotId } from '@mihari/cloudmap';
import type { Snapshot } from '@mihari/cloudmap';
import { beforeAll, describe, expect, it } from 'vitest';

import { fixture } from '../testing.js';
import { applyServerLimits } from './limits.js';

let base: Snapshot;

beforeAll(async () => {
  base = validateSnapshot(JSON.parse(await readFile(fixture('snapshots/aws-small.json'), 'utf8')));
});

describe('applyServerLimits', () => {
  it('returns the same snapshot when the server set no limit', async () => {
    const limited = await applyServerLimits(base, {});
    expect(limited.snapshot).toBe(base);
    expect(limited.dropped).toBe(0);
  });

  it('truncates deterministically to maxResources and keeps the document valid', async () => {
    const limited = await applyServerLimits(base, { maxResources: 3 });
    expect(limited.snapshot.resources).toHaveLength(3);
    expect(limited.dropped).toBe(base.resources.length - 3);
    expect(await verifySnapshotId(limited.snapshot)).toBe(true);
    expect(() => validateSnapshot(limited.snapshot)).not.toThrow();

    const again = await applyServerLimits(base, { maxResources: 3 });
    expect(again.snapshot.id).toBe(limited.snapshot.id);
    expect(again.snapshot.resources.map((r) => r.id)).toEqual(limited.snapshot.resources.map((r) => r.id));
  });

  it('never leaves a relationship pointing at a resource it dropped', async () => {
    const limited = await applyServerLimits(base, { maxResources: 2 });
    const kept = new Set(limited.snapshot.resources.map((r) => r.id));
    for (const relationship of limited.snapshot.relationships) {
      expect(kept.has(relationship.from)).toBe(true);
      expect(kept.has(relationship.to)).toBe(true);
    }
  });

  it('says so in coverage rather than pretending the map is complete', async () => {
    const limited = await applyServerLimits(base, { maxResources: 1 });
    const row = limited.snapshot.coverage.find((entry) => entry.status === 'truncated');
    expect(row?.service).toBe('agent');
    expect(row?.error).toMatch(/maxResources/);
  });

  it('drops the kinds the server excluded', async () => {
    const kind = base.resources[0]?.kind ?? '';
    const limited = await applyServerLimits(base, { excludedKinds: [kind] });
    expect(limited.snapshot.resources.some((r) => r.kind === kind)).toBe(false);
    expect(limited.excluded).toBeGreaterThan(0);
    expect(limited.snapshot.stats.byKind[kind]).toBeUndefined();
  });

  it('recomputes the statistics from the rows that survived', async () => {
    const limited = await applyServerLimits(base, { maxResources: 2 });
    expect(limited.snapshot.stats.resources).toBe(2);
    expect(limited.snapshot.stats.relationships).toBe(limited.snapshot.relationships.length);
  });
});
