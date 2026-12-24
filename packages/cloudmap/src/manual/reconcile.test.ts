// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { ManualOp } from './schema.js';
import { parseManualOp } from './schema.js';
import { effectiveOps, reconcile, reconcileOp, slotKey } from './reconcile.js';

const id = (c: string): string => c.repeat(26);
const NODE = id('a');
const OTHER = id('b');

/** mulberry32 — a seeded PRNG, so a "shuffled" log is the same shuffle on every machine and every run. */
const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    const t0 = Math.imul(state ^ (state >>> 15), 1 | state);
    const t1 = (t0 + Math.imul(t0 ^ (t0 >>> 7), 61 | t0)) ^ t0;
    return ((t1 ^ (t1 >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/** Fisher-Yates driven by the seeded PRNG; never `Math.random`, so a failure is reproducible. */
const shuffle = <T>(items: readonly T[], seed: number): readonly T[] => {
  const random = mulberry32(seed);
  return items.reduce<T[]>((acc, _item, index) => {
    const swap = Math.floor(random() * (index + 1));
    return [...acc.slice(0, swap), acc[index] as T, ...acc.slice(swap, index), ...acc.slice(index + 1)];
  }, [...items]);
};

/** Builds an op from a template; a key set to `undefined` is dropped, since a strict schema rejects the key itself. */
const op = (over: Record<string, unknown>): ManualOp => {
  const merged = { op: 'node.rename', field: 'label', nodeId: NODE, label: 'x', opId: 'op-1', version: 1, versionNonce: 100, updated: 1_000, isDeleted: false, actor: 'ana', ...over };
  return parseManualOp(Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)));
};

describe('slots', () => {
  it('gives each owned field of each target its own slot', () => {
    expect(slotKey(op({}))).toBe(slotKey(op({ label: 'other', version: 4 })));
    expect(slotKey(op({}))).not.toBe(slotKey(op({ op: 'node.hide', field: 'hidden', label: undefined, hidden: true })));
    expect(slotKey(op({ nodeId: OTHER }))).not.toBe(slotKey(op({})));
  });

  it('gives each note its own slot, so two notes on one node never overwrite each other', () => {
    const first = op({ op: 'note.add', field: 'note', label: undefined, noteId: 'n1', body: 'a' });
    const second = op({ op: 'note.add', field: 'note', label: undefined, noteId: 'n2', body: 'b' });
    expect(slotKey(first)).not.toBe(slotKey(second));
    expect(reconcile([first, second])).toHaveLength(2);
  });

  it('puts an edge assertion and its visibility on separate slots', () => {
    const added = op({ op: 'edge.add', field: undefined, label: undefined, relType: 'manual:depends_on', from: NODE, to: OTHER, nodeId: undefined });
    const hidden = op({ op: 'edge.hide', field: 'hidden', label: undefined, nodeId: undefined, edgeKey: 'manual:depends_on|' + NODE + '|' + OTHER, hidden: true });
    expect(slotKey(added)).not.toBe(slotKey(hidden));
  });
});

describe('last-write-wins, ported from Excalidraw', () => {
  it('takes the higher version', () => {
    const older = op({ version: 1, label: 'old' });
    const newer = op({ version: 2, label: 'new' });
    expect(reconcileOp(older, newer)).toBe(newer);
    expect(reconcileOp(newer, older)).toBe(newer);
  });

  it('breaks a version tie on the LOWEST versionNonce', () => {
    const low = op({ version: 3, versionNonce: 10, label: 'low' });
    const high = op({ version: 3, versionNonce: 900, label: 'high' });
    expect(reconcileOp(low, high)).toBe(low);
    expect(reconcileOp(high, low)).toBe(low);
  });

  it('breaks a nonce tie on the later `updated`, then on the opId, so the order is total', () => {
    const early = op({ version: 3, versionNonce: 10, updated: 1_000, opId: 'op-z' });
    const late = op({ version: 3, versionNonce: 10, updated: 2_000, opId: 'op-a' });
    expect(reconcileOp(early, late)).toBe(late);
    const a = op({ version: 3, versionNonce: 10, updated: 1_000, opId: 'op-a' });
    const z = op({ version: 3, versionNonce: 10, updated: 1_000, opId: 'op-z' });
    expect(reconcileOp(a, z)).toBe(a);
    expect(reconcileOp(z, a)).toBe(a);
  });

  it('keeps a tombstone as the winner when it is the newest assertion on the slot', () => {
    const live = op({ version: 1 });
    const gone = op({ version: 2, isDeleted: true });
    expect(reconcile([live, gone])).toEqual([gone]);
    expect(effectiveOps([live, gone])).toEqual([]);
  });

  it('lets a later revision resurrect a withdrawn assertion', () => {
    const gone = op({ version: 2, isDeleted: true });
    const back = op({ version: 3, label: 'back' });
    expect(effectiveOps([gone, back])).toEqual([back]);
  });
});

/** One log with competing revisions on several slots, distinct nonces, and a tombstone. */
const log: readonly ManualOp[] = [
  op({ opId: 'r1', version: 1, versionNonce: 500, label: 'first' }),
  op({ opId: 'r1', version: 2, versionNonce: 20, label: 'second' }),
  op({ opId: 'r1', version: 2, versionNonce: 700, label: 'loser' }),
  op({ opId: 'h1', op: 'node.hide', field: 'hidden', label: undefined, hidden: true, version: 1, versionNonce: 3 }),
  op({ opId: 'h1', op: 'node.hide', field: 'hidden', label: undefined, hidden: false, version: 2, versionNonce: 8 }),
  op({ opId: 'p1', op: 'pin.set', field: 'pin', label: undefined, pin: { x: 1, y: 2 }, version: 5, versionNonce: 44 }),
  op({ opId: 'p1', op: 'pin.set', field: 'pin', label: undefined, pin: null, version: 4, versionNonce: 1 }),
  op({ opId: 'n1', op: 'note.add', field: 'note', label: undefined, noteId: 'n1', body: 'hello', version: 1, versionNonce: 60 }),
  op({ opId: 'n1', op: 'note.remove', field: 'note', label: undefined, noteId: 'n1', version: 2, versionNonce: 61, isDeleted: true }),
  op({ opId: 'r2', nodeId: OTHER, version: 1, versionNonce: 9, label: 'other node' }),
];

describe('reconcile over a shuffled op log', () => {
  it('is commutative: any two orders of the same log reconcile to the same value', () => {
    const base = reconcile(log);
    for (const seed of [1, 7, 42, 1234, 99_991]) {
      expect(reconcile(shuffle(log, seed))).toEqual(base);
      expect(reconcile([...log].reverse())).toEqual(base);
    }
  });

  it('is idempotent: reconciling the result again changes nothing', () => {
    const once = reconcile(log);
    expect(reconcile(once)).toEqual(once);
    expect(reconcile(reconcile(reconcile(log)))).toEqual(once);
  });

  it('picks one winner per slot and keeps every slot', () => {
    const winners = reconcile(log);
    expect(new Set(winners.map((entry) => slotKey(entry))).size).toBe(winners.length);
    expect(winners.map((entry) => slotKey(entry))).toEqual([...winners.map((entry) => slotKey(entry))].sort());
    expect(winners.find((entry) => entry.op === 'node.rename' && entry.nodeId === NODE && entry.label === 'second')).toBeDefined();
    expect(winners.find((entry) => entry.op === 'pin.set' && entry.pin !== null)).toBeDefined();
  });

  it('drops nothing on a shuffle — the same slots survive whatever the order', () => {
    const slots = (ops: readonly ManualOp[]): readonly string[] => [...new Set(ops.map((entry) => slotKey(entry)))].sort();
    expect(slots(reconcile(shuffle(log, 5)))).toEqual(slots(log));
  });

  it('replays a long log in time that grows with its length, not with its square', () => {
    const slots = 20_000;
    const template = op({ op: 'node.hide', field: 'hidden', label: undefined, hidden: true });
    const long = Array.from({ length: slots }, (_, index) => ({ ...template, nodeId: String(index) }) as ManualOp);
    const start = performance.now();
    expect(reconcile(long)).toHaveLength(slots);
    // Copying what was read so far for each op takes more than ten seconds here; one pass takes a few milliseconds.
    expect(performance.now() - start).toBeLessThan(2_000);
  }, 60_000);

  it('never modifies the log it is given', () => {
    const before = JSON.parse(JSON.stringify(log)) as unknown;
    reconcile(shuffle(log, 3));
    effectiveOps(log);
    expect(JSON.parse(JSON.stringify(log))).toEqual(before);
  });
});
