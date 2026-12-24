// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CELL_GAP,
  DEFAULT_ASPECT,
  REORDER_THRESHOLD,
  cellSizeOf,
  containerChurn,
  loadPotpackLeafPacker,
  packGrid,
} from './grid.js';
import type { CellRect, GridLayout, LeafPacker } from './grid.js';
import type { LayoutPlan, PlanEdge, PlanNode } from './types.js';

/** One line of {@link buildPlan}: a box, its container, and what makes it wide. */
interface Spec {
  readonly id: string;
  readonly kind?: string;
  readonly parent?: string;
  readonly zone?: string;
  readonly label?: string;
  readonly count?: number;
}

const planNode = (spec: Spec): PlanNode => ({
  id: spec.id,
  kind: spec.kind ?? 'instance',
  label: spec.label ?? spec.id,
  parentId: spec.parent ?? null,
  icon: 'lu:box',
  badges: [],
  virtual: false,
  ...(spec.zone === undefined ? {} : { zone: spec.zone }),
  ...(spec.count === undefined ? {} : { summary: { of: spec.kind ?? 'instance', count: spec.count } }),
});

const planEdge = (from: string, to: string): PlanEdge => ({ id: `routes_to|${from}|${to}`, from, to, kind: 'routes_to', confidence: 'inferred' });

const buildPlan = (specs: readonly Spec[], edges: readonly PlanEdge[] = []): LayoutPlan => ({
  nodes: specs.map(planNode),
  edges,
  hiddenNodes: 0,
  summaryNodes: 0,
});

/** Deep-freezes a plan so a mutating packer throws instead of quietly reordering its input. */
const freezePlan = (plan: LayoutPlan): LayoutPlan => {
  for (const node of plan.nodes) Object.freeze(node);
  for (const edge of plan.edges) Object.freeze(edge);
  Object.freeze(plan.nodes);
  Object.freeze(plan.edges);
  return Object.freeze(plan);
};

const cellOf = (layout: GridLayout, id: string): CellRect => {
  const cell = layout.cells.get(id);
  if (cell === undefined) throw new Error(`no cell for ${id}`);
  return cell;
};

const orderOf = (layout: GridLayout, containerId: string): readonly string[] => layout.order.get(containerId) ?? [];

const overlaps = (a: CellRect, b: CellRect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Ids of every node nobody else names as a parent — the boxes an overlap check must separate. */
const leafIds = (plan: LayoutPlan): readonly string[] => {
  const parents = new Set(plan.nodes.map((n) => n.parentId).filter((id): id is string => id !== null));
  return plan.nodes.filter((n) => !parents.has(n.id)).map((n) => n.id);
};

const overlappingPairs = (plan: LayoutPlan, layout: GridLayout): string[] => {
  const ids = leafIds(plan);
  const pairs: string[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const [a, b] = [ids[i] as string, ids[j] as string];
      if (overlaps(cellOf(layout, a), cellOf(layout, b))) pairs.push(`${a}~${b}`);
    }
  }
  return pairs;
};

const contains = (outer: CellRect, inner: CellRect): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

const serialise = (layout: GridLayout): string =>
  JSON.stringify({
    cells: [...layout.cells].sort(([a], [b]) => a.localeCompare(b)),
    order: [...layout.order].sort(([a], [b]) => a.localeCompare(b)),
    zones: layout.zones,
    width: layout.width,
    height: layout.height,
  });

const leaves = (count: number, parent: string, prefix = 's'): Spec[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${String(i).padStart(2, '0')}`, parent }));

const arbEstate = fc.array(
  fc.record({
    kind: fc.constantFrom('instance', 'database', 'load_balancer', 'bucket', 'function', 'container_cluster', 'queue'),
    container: fc.integer({ min: 0, max: 2 }),
    zone: fc.constantFrom('eu-west-1a', 'eu-west-1b', ''),
  }),
  { minLength: 1, maxLength: 40 },
);

const estatePlan = (rows: readonly { kind: string; container: number; zone: string }[]): LayoutPlan =>
  buildPlan([
    { id: 'acct', kind: 'account' },
    ...[0, 1, 2].map((i) => ({ id: `vpc${i}`, kind: 'network', parent: 'acct' })),
    ...rows.map((row, i) => ({
      id: `n${String(i).padStart(2, '0')}`,
      kind: row.kind,
      parent: `vpc${row.container}`,
      ...(row.zone === '' ? {} : { zone: row.zone }),
    })),
  ]);

describe('cellSizeOf', () => {
  it('derives the footprint from the registry classification, not from a second kind list', () => {
    expect(cellSizeOf(planNode({ id: 'i', kind: 'instance' }))).toEqual({ w: 1, h: 1 });
    expect(cellSizeOf(planNode({ id: 'd', kind: 'database' }))).toEqual({ w: 2, h: 1 });
    expect(cellSizeOf(planNode({ id: 'c', kind: 'cache' }))).toEqual({ w: 2, h: 1 });
    expect(cellSizeOf(planNode({ id: 'l', kind: 'load_balancer' }))).toEqual({ w: 2, h: 1 });
    expect(cellSizeOf(planNode({ id: 'b', kind: 'bucket' }))).toEqual({ w: 1, h: 1 });
  });

  it('gives a childless cluster an n x m block that grows with what it stands for', () => {
    const small = cellSizeOf(planNode({ id: 'k', kind: 'container_cluster', count: 4 }));
    const large = cellSizeOf(planNode({ id: 'k', kind: 'container_cluster', count: 64 }));
    expect(small.w * small.h).toBeGreaterThan(1);
    expect(large.w * large.h).toBeGreaterThan(small.w * small.h);
  });

  it('treats an undocumented kind as one cell instead of throwing', () => {
    expect(cellSizeOf(planNode({ id: 'x', kind: 'quantum_thing' }))).toEqual({ w: 1, h: 1 });
  });
});

describe('packGrid', () => {
  it('never overlaps two boxes', () => {
    fc.assert(
      fc.property(arbEstate, (rows) => {
        const plan = estatePlan(rows);
        expect(overlappingPairs(plan, packGrid(plan))).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });

  it('keeps every child inside its container', () => {
    fc.assert(
      fc.property(arbEstate, (rows) => {
        const plan = estatePlan(rows);
        const layout = packGrid(plan);
        for (const node of plan.nodes) {
          if (node.parentId === null) continue;
          expect(contains(cellOf(layout, node.parentId), cellOf(layout, node.id))).toBe(true);
        }
      }),
      { numRuns: 60 },
    );
  });

  it('places integer cells only', () => {
    const layout = packGrid(estatePlan([{ kind: 'database', container: 0, zone: '' }, { kind: 'instance', container: 1, zone: 'eu-west-1a' }]));
    for (const cell of layout.cells.values()) {
      expect(Number.isInteger(cell.x) && Number.isInteger(cell.y) && Number.isInteger(cell.w) && Number.isInteger(cell.h)).toBe(true);
    }
  });

  it('holds the container aspect near the target', () => {
    for (const count of [6, 8, 12, 17, 30, 64]) {
      const layout = packGrid(buildPlan([{ id: 'c', kind: 'network' }, ...leaves(count, 'c')]));
      const cell = cellOf(layout, 'c');
      const aspect = (cell.w - 2 * CELL_GAP) / (cell.h - 2 * CELL_GAP);
      expect(Math.abs(aspect - DEFAULT_ASPECT), `aspect ${aspect} at ${count} cells`).toBeLessThanOrEqual(0.6);
    }
  });

  it('pads a container by one cell on every side', () => {
    const layout = packGrid(buildPlan([{ id: 'c', kind: 'network' }, { id: 'a', parent: 'c' }]));
    expect(cellOf(layout, 'c')).toEqual({ x: 0, y: 0, w: 1 + 2 * CELL_GAP, h: 1 + 2 * CELL_GAP });
    expect(cellOf(layout, 'a')).toEqual({ x: CELL_GAP, y: CELL_GAP, w: 1, h: 1 });
  });

  it('lays zones side by side in zone order, each one contiguous', () => {
    const plan = buildPlan([
      { id: 'vpc', kind: 'network' },
      ...leaves(3, 'vpc', 'b').map((s) => ({ ...s, zone: 'eu-west-1b' })),
      ...leaves(3, 'vpc', 'a').map((s) => ({ ...s, zone: 'eu-west-1a' })),
    ]);
    const layout = packGrid(plan);
    expect(layout.zones.map((z) => z.zone)).toEqual(['eu-west-1a', 'eu-west-1b']);
    const [first, second] = layout.zones;
    if (first === undefined || second === undefined) throw new Error('two zones expected');
    expect(first.cell.x + first.cell.w).toBeLessThanOrEqual(second.cell.x);
    for (const id of ['a00', 'a01', 'a02']) expect(contains(first.cell, cellOf(layout, id))).toBe(true);
    for (const id of ['b00', 'b01', 'b02']) expect(contains(second.cell, cellOf(layout, id))).toBe(true);
  });

  it('orders cells by (kind, name, id) when no edge says otherwise', () => {
    const plan = buildPlan([
      { id: 'c', kind: 'network' },
      { id: 'z', kind: 'instance', parent: 'c', label: 'zulu' },
      { id: 'a', kind: 'instance', parent: 'c', label: 'alpha' },
      { id: 'db', kind: 'database', parent: 'c', label: 'alpha' },
    ]);
    // `instance` outranks `database` in the taxonomy order, then name, then id.
    expect(orderOf(packGrid(plan), 'c')).toEqual(['a', 'z', 'db']);
  });

  it('pulls a connected pair together with the adjacency-aware pre-order', () => {
    const specs = [{ id: 'c', kind: 'network' }, ...leaves(6, 'c')];
    const plan = buildPlan(specs, [planEdge('s05', 's04'), planEdge('s05', 's03')]);
    const order = orderOf(packGrid(plan), 'c');
    // BFS starts at the most connected cell and walks its neighbours first.
    expect(order.slice(0, 3)).toEqual(['s05', 's03', 's04']);
  });

  it('is a pure function of the plan', () => {
    fc.assert(
      fc.property(arbEstate, (rows) => {
        const plan = freezePlan(estatePlan(rows));
        const before = JSON.stringify(plan);
        packGrid(plan);
        expect(JSON.stringify(plan)).toEqual(before);
      }),
      { numRuns: 40 },
    );
  });

  it('gives byte-identical output for identical input, twice', () => {
    fc.assert(
      fc.property(arbEstate, (rows) => {
        expect(serialise(packGrid(estatePlan(rows)))).toEqual(serialise(packGrid(estatePlan(rows))));
      }),
      { numRuns: 40 },
    );
  });
});

describe('containerChurn', () => {
  it('measures the share of a container that moved', () => {
    expect(containerChurn(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd'])).toBe(0);
    expect(containerChurn(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'e'])).toBeCloseTo(0.5, 5);
    expect(containerChurn(undefined, ['a'])).toBe(1);
    expect(containerChurn([], [])).toBe(0);
  });
});

describe('packGrid stability', () => {
  const base = [{ id: 'c', kind: 'network' }, ...leaves(14, 'c')];

  it('reuses the previous order when less than 20 % of a container changed', () => {
    const first = packGrid(buildPlan(base));
    const before = orderOf(first, 'c');
    // One added cell out of fifteen: 6.7 % churn, well under the threshold. Its name
    // sorts first, so a fresh sort would put it at slot 0 and move every other tile.
    const next = packGrid(buildPlan([...base, { id: 'a00', parent: 'c' }]), { previous: first });
    expect(orderOf(next, 'c')).toEqual([...before, 'a00']);
    for (const id of before) expect(cellOf(next, id)).toEqual(cellOf(first, id));
  });

  it('drops a removed cell without reshuffling the survivors', () => {
    const first = packGrid(buildPlan(base));
    const survivors = orderOf(first, 'c').filter((id) => id !== 's07');
    const next = packGrid(buildPlan(base.filter((s) => s.id !== 's07')), { previous: first });
    expect(orderOf(next, 'c')).toEqual(survivors);
  });

  it('re-sorts once the container changed past the threshold', () => {
    const first = packGrid(buildPlan(base));
    const churned = [{ id: 'c', kind: 'network' }, ...leaves(7, 'c'), ...leaves(7, 'c', 'a')];
    expect(containerChurn(orderOf(first, 'c'), churned.slice(1).map((s) => s.id))).toBeGreaterThanOrEqual(REORDER_THRESHOLD);
    const next = packGrid(buildPlan(churned), { previous: first });
    expect(orderOf(next, 'c')[0]).toBe('a00');
  });

  it('ignores a previous order that names a container this run does not hold', () => {
    const stale: GridLayout = packGrid(buildPlan([{ id: 'other', kind: 'network' }, ...leaves(3, 'other')]));
    const layout = packGrid(buildPlan(base), { previous: stale });
    expect(orderOf(layout, 'c')).toEqual(leaves(14, 'c').map((s) => s.id));
  });
});

describe('packGrid leaf packer', () => {
  const plan = buildPlan([{ id: 'c', kind: 'network' }, ...leaves(9, 'c')]);

  it('discards a leaf packer that reorders the shelf', () => {
    const shelf = packGrid(plan);
    const reversing: LeafPacker = (boxes) => boxes.map((_, i) => ({ x: 0, y: (boxes.length - 1 - i) * 3 }));
    expect(serialise(packGrid(plan, { leafPacker: reversing }))).toEqual(serialise(shelf));
  });

  it('keeps a leaf packer that preserves the shelf order and packs tighter', () => {
    // Nine unit cells in one row-major 3 x 3 block with no gaps: same order, smaller area.
    const tight: LeafPacker = (boxes) => boxes.map((_, i) => ({ x: i % 3, y: Math.floor(i / 3) }));
    const layout = packGrid(plan, { leafPacker: tight });
    expect(cellOf(layout, 'c')).toEqual({ x: 0, y: 0, w: 3 + 2 * CELL_GAP, h: 3 + 2 * CELL_GAP });
    expect(orderOf(layout, 'c')).toEqual(leaves(9, 'c').map((s) => s.id));
  });

  it('accepts potpack itself only under the same rule, and never lets it overlap', async () => {
    const packer = await loadPotpackLeafPacker();
    if (packer === undefined) return;
    const layout = packGrid(plan, { leafPacker: packer });
    expect(overlappingPairs(plan, layout)).toEqual([]);
    expect(orderOf(layout, 'c')).toEqual(leaves(9, 'c').map((s) => s.id));
    expect(serialise(packGrid(plan, { leafPacker: packer }))).toEqual(serialise(layout));
  });

  it('never hands the packer the boxes the caller owns', async () => {
    const packer = await loadPotpackLeafPacker();
    if (packer === undefined) return;
    const boxes = Object.freeze([Object.freeze({ w: 2, h: 1 }), Object.freeze({ w: 1, h: 3 })]);
    expect(() => packer(boxes)).not.toThrow();
    expect(boxes.map((b) => ({ ...b }))).toEqual([{ w: 2, h: 1 }, { w: 1, h: 3 }]);
  });
});
