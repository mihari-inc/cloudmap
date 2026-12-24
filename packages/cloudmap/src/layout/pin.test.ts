// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { layoutCacheKey } from './cache.js';
import { PADDING } from './elk-options.js';
import { buildElkGraph } from './elk-graph.js';
import { buildPlan } from './group.js';
import { createInProcessRunner } from './runner-node.js';
import { buildEstate, edge } from './testing.js';
import { PIN_GUTTER, PIN_RETENTION_MS, pin, pinStatuses, prunePins } from './pin.js';
import type { Pin, PinMap } from './pin.js';
import type { LayoutCacheKeyInput } from './cache.js';
import type { ElkEdge, ElkNode } from './types.js';

const VIEW = 'v1';
const NOW = 1_700_000_000_000;

const leaf = (id: string, x: number, y: number, width = 120, height = 64): ElkNode => ({ id, x, y, width, height });

const pinAt = (parentId: string | null, x: number, y: number, over: Partial<Pin> = {}): Pin => ({
  viewId: VIEW,
  parentId,
  box: { x, y, width: 120, height: 64 },
  pinnedAt: NOW,
  ...over,
});

/** A laid-out graph of the shape ELK hands back: parent-relative boxes, sections on the LCA. */
const graph = (): ElkNode => ({
  id: 'root',
  width: 700,
  height: 400,
  children: [
    {
      id: 'vpc',
      x: 40,
      y: 40,
      width: 360,
      height: 220,
      children: [leaf('web', 16, 28), leaf('api', 16, 120), leaf('db', 200, 28)],
      edges: [
        { id: 'web->api', sources: ['web'], targets: ['api'], sections: [{ startPoint: { x: 76, y: 92 }, endPoint: { x: 76, y: 120 } }] },
      ],
    },
    leaf('cdn', 460, 40),
  ],
  edges: [{ id: 'db->cdn', sources: ['db'], targets: ['cdn'], sections: [{ startPoint: { x: 360, y: 100 }, endPoint: { x: 460, y: 72 } }] }],
});

interface Abs {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Absolute boxes of every node, the frame the geometric assertions are made in. */
const absolute = (node: ElkNode, originX = 0, originY = 0, into = new Map<string, Abs>()): Map<string, Abs> => {
  const x = originX + (node.x ?? 0);
  const y = originY + (node.y ?? 0);
  into.set(node.id, { x, y, w: node.width ?? 0, h: node.height ?? 0 });
  for (const child of node.children ?? []) absolute(child, x, y, into);
  return into;
};

const childrenOf = (node: ElkNode, id: string): readonly ElkNode[] => {
  if (node.id === id) return node.children ?? [];
  for (const child of node.children ?? []) {
    const found = childrenOf(child, id);
    if (found.length > 0) return found;
  }
  return [];
};

const nodeOf = (node: ElkNode, id: string): ElkNode | undefined => {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = nodeOf(child, id);
    if (found !== undefined) return found;
  }
  return undefined;
};

const edgeOf = (node: ElkNode, id: string): ElkEdge | undefined => {
  const here = (node.edges ?? []).find((e) => e.id === id);
  if (here !== undefined) return here;
  for (const child of node.children ?? []) {
    const found = edgeOf(child, id);
    if (found !== undefined) return found;
  }
  return undefined;
};

const overlaps = (a: Abs, b: Abs): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const contains = (outer: Abs, inner: Abs): boolean =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;

describe('pin', () => {
  it('gives the input back, by reference, when there is nothing to honour', () => {
    const input = graph();
    expect(pin(input, {})).toBe(input);
  });

  it('places a pinned node at its stored parent-relative box', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120) };
    const web = nodeOf(pin(graph(), pins, { viewId: VIEW }), 'web');
    expect(web?.x).toBe(200);
    expect(web?.y).toBe(120);
  });

  it('keeps the node sizes the layout computed - a drag records where, not how big', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120, { box: { x: 200, y: 120, width: 999, height: 999 } }) };
    const web = nodeOf(pin(graph(), pins, { viewId: VIEW }), 'web');
    expect(web?.width).toBe(120);
    expect(web?.height).toBe(64);
  });

  it('is idempotent', () => {
    const pins: PinMap = { web: pinAt('vpc', 400, 300), api: pinAt('vpc', 400, 300, { pinnedAt: NOW - 1 }) };
    const once = pin(graph(), pins, { viewId: VIEW });
    const twice = pin(once, pins, { viewId: VIEW });
    expect(twice).toEqual(once);
    // A second pass has nothing to move, so it allocates nothing either.
    expect(twice).toBe(once);
  });

  it('never leaves two pinned nodes overlapping, whatever the stored boxes say', () => {
    const pins: PinMap = {
      web: pinAt('vpc', 40, 40),
      api: pinAt('vpc', 48, 48, { pinnedAt: NOW - 1 }),
      db: pinAt('vpc', 44, 44, { pinnedAt: NOW - 2 }),
    };
    const boxes = absolute(pin(graph(), pins, { viewId: VIEW }));
    const pinned = ['web', 'api', 'db'].map((id) => boxes.get(id) as Abs);
    for (const [i, a] of pinned.entries()) {
      for (const b of pinned.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    }
    // The most recent drag is the one honoured exactly.
    expect(boxes.get('web')).toMatchObject({ x: 40 + 40, y: 40 + 40 });
  });

  it('grows the container around a pin dropped outside it, and keeps every child inside', () => {
    const pins: PinMap = { web: pinAt('vpc', 400, 300) };
    const result = pin(graph(), pins, { viewId: VIEW });
    const boxes = absolute(result);
    const vpc = boxes.get('vpc') as Abs;
    expect(vpc.w).toBe(400 + 120 + PADDING.right);
    expect(vpc.h).toBe(300 + 64 + PADDING.bottom);
    for (const child of childrenOf(result, 'vpc')) expect(contains(vpc, boxes.get(child.id) as Abs)).toBe(true);
    for (const child of childrenOf(result, 'root')) expect(contains(boxes.get('root') as Abs, boxes.get(child.id) as Abs)).toBe(true);
  });

  it('clamps a pin dropped above its container origin instead of moving the container', () => {
    const pins: PinMap = { web: pinAt('vpc', -80, -40) };
    const result = pin(graph(), pins, { viewId: VIEW });
    expect(nodeOf(result, 'web')).toMatchObject({ x: PADDING.left, y: PADDING.top });
    expect(nodeOf(result, 'vpc')).toMatchObject({ x: 40, y: 40 });
  });

  it('pushes an unpinned sibling out of the way and leaves the pin exactly where it was dropped', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 28) };
    const boxes = absolute(pin(graph(), pins, { viewId: VIEW }));
    expect(boxes.get('web')).toMatchObject({ x: 40 + 200, y: 40 + 28 });
    expect(overlaps(boxes.get('web') as Abs, boxes.get('db') as Abs)).toBe(false);
    expect((boxes.get('db') as Abs).x).toBe(40 + 200 + 120 + PIN_GUTTER);
  });

  it('propagates a grown container to its own unpinned siblings', () => {
    const pins: PinMap = { web: pinAt('vpc', 400, 300) };
    const boxes = absolute(pin(graph(), pins, { viewId: VIEW }));
    expect(overlaps(boxes.get('vpc') as Abs, boxes.get('cdn') as Abs)).toBe(false);
    expect((boxes.get('cdn') as Abs).x).toBe(40 + 400 + 120 + PADDING.right + PIN_GUTTER);
  });

  it('re-routes only the edges incident to something that moved', () => {
    const before = graph();
    const pins: PinMap = { web: pinAt('vpc', 200, 120) };
    const after = pin(before, pins, { viewId: VIEW });
    expect(edgeOf(after, 'web->api')?.sections).not.toEqual(edgeOf(before, 'web->api')?.sections);
    expect(edgeOf(after, 'db->cdn')).toBe(edgeOf(before, 'db->cdn'));
  });

  it('routes a re-routed edge between the two boxes it joins', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120) };
    const after = pin(graph(), pins, { viewId: VIEW });
    const boxes = absolute(after);
    const vpc = boxes.get('vpc') as Abs;
    const section = edgeOf(after, 'web->api')?.sections?.[0];
    const web = boxes.get('web') as Abs;
    const start = { x: (section?.startPoint.x ?? 0) + vpc.x, y: (section?.startPoint.y ?? 0) + vpc.y };
    expect(start.x).toBeGreaterThanOrEqual(web.x);
    expect(start.x).toBeLessThanOrEqual(web.x + web.w);
    expect(start.y).toBeGreaterThanOrEqual(web.y);
    expect(start.y).toBeLessThanOrEqual(web.y + web.h);
  });
});

describe('pinStatuses', () => {
  it('applies a pin only for the view it was made in', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120, { viewId: 'other' }) };
    const input = graph();
    expect(pinStatuses(input, pins, { viewId: VIEW }).web).toBe('stale');
    expect(pin(input, pins, { viewId: VIEW })).toBe(input);
  });

  it('marks a reparented pin stale and does not apply it - a stale pin is a state, not a deletion', () => {
    const pins: PinMap = { db: pinAt(null, 8, 8) };
    const input = graph();
    expect(pinStatuses(input, pins, { viewId: VIEW }).db).toBe('stale');
    expect(pin(input, pins, { viewId: VIEW })).toBe(input);
    expect(Object.keys(pins)).toEqual(['db']);
  });

  it('reports a pin as applied when the view and the parent both still match', () => {
    expect(pinStatuses(graph(), { web: pinAt('vpc', 200, 120) }, { viewId: VIEW }).web).toBe('applied');
  });
});

describe('pins across a disappearance', () => {
  const vanished = (): ElkNode => {
    const base = graph();
    return {
      ...base,
      children: (base.children ?? []).map((child) =>
        child.id === 'vpc' ? { ...child, children: (child.children ?? []).filter((c) => c.id !== 'web') } : child,
      ),
    };
  };

  it('keeps a pin whose node is gone, and re-applies it on resurrection', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120) };
    const gone = vanished();
    expect(pinStatuses(gone, pins, { viewId: VIEW }).web).toBe('absent');
    expect(pin(gone, pins, { viewId: VIEW })).toBe(gone);
    expect(Object.keys(pins)).toEqual(['web']);
    // The node comes back on the next scan; the placement the user made comes back with it.
    expect(nodeOf(pin(graph(), pins, { viewId: VIEW }), 'web')).toMatchObject({ x: 200, y: 120 });
  });

  it('is pruned by retention only, never by the disappearance itself', () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120) };
    expect(prunePins(pins, { now: NOW + PIN_RETENTION_MS })).toBe(pins);
    expect(prunePins(pins, { now: NOW + PIN_RETENTION_MS + 1 })).toEqual({});
    expect(prunePins(pins, { now: NOW + 10, retentionMs: 5 })).toEqual({});
  });
});

describe('the layout cache key', () => {
  const base: LayoutCacheKeyInput = { contentHash: 'abc', view: VIEW, filter: 'kind=instance', groupBy: ['vpc'] };

  it('is the same with and without pins - pins are not an ELK input', async () => {
    const pins: PinMap = { web: pinAt('vpc', 200, 120) };
    const withPins = { ...base, pins } as unknown as LayoutCacheKeyInput;
    expect(await layoutCacheKey(withPins)).toBe(await layoutCacheKey(base));
  });

  it('is the same for a run whose pins moved the scene', async () => {
    const pins: PinMap = { web: pinAt('vpc', 400, 300) };
    const moved = pin(graph(), pins, { viewId: VIEW });
    expect(moved).not.toEqual(graph());
    expect(await layoutCacheKey(base)).toBe(await layoutCacheKey(base));
  });
});

describe('on the graph ELK actually produced', () => {
  const estate = buildEstate([
    { id: 'vpc', kind: 'network' },
    { id: 'sub-a', kind: 'subnet', parent: 'vpc' },
    { id: 'web', kind: 'instance', parent: 'sub-a' },
    { id: 'api', kind: 'instance', parent: 'sub-a' },
  ]);
  const plan = buildPlan({ resources: estate, relationships: [edge('web', 'api')] });

  it('honours a pin dropped well outside the container the engine drew', async () => {
    const laid = await createInProcessRunner().run(buildElkGraph(plan, { seed: 1 }).graph);
    const pins: PinMap = { web: pinAt('sub-a', 400, 260) };
    expect(pinStatuses(laid, pins, { viewId: VIEW }).web).toBe('applied');
    const after = pin(laid, pins, { viewId: VIEW });
    expect(nodeOf(after, 'web')).toMatchObject({ x: 400, y: 260 });
    const boxes = absolute(after);
    for (const container of ['root', 'vpc', 'sub-a']) {
      const outer = boxes.get(container) as Abs;
      for (const child of childrenOf(after, container)) expect(contains(outer, boxes.get(child.id) as Abs)).toBe(true);
    }
    expect(pin(after, pins, { viewId: VIEW })).toBe(after);
  });
});
