// SPDX-License-Identifier: MIT
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { packGrid } from '../../layout/grid.js';
import type { LayoutPlan, PlanNode } from '../../layout/types.js';
import { ISO_RATIOS, isoCorners, isoScreenBounds, project, unproject } from './project.js';

const planNode = (id: string, kind: string, parentId: string | null): PlanNode => ({
  id,
  kind,
  label: id,
  parentId,
  icon: 'lu:box',
  badges: [],
  virtual: false,
});

/** A packed floor plan of `rows` leaves spread over three containers: the cells the renderer is fed. */
const packedCells = (rows: readonly { kind: string; container: number }[]): readonly { x: number; y: number; w: number; h: number }[] => {
  const plan: LayoutPlan = {
    nodes: [
      planNode('acct', 'account', null),
      ...[0, 1, 2].map((i) => planNode(`vpc${String(i)}`, 'network', 'acct')),
      ...rows.map((row, i) => planNode(`n${String(i).padStart(2, '0')}`, row.kind, `vpc${String(row.container)}`)),
    ],
    edges: [],
    hiddenNodes: 0,
    summaryNodes: 0,
  };
  return [...packGrid(plan).cells.values()];
};

const arbRows = fc.array(fc.record({ kind: fc.constantFrom('instance', 'database', 'bucket', 'load_balancer'), container: fc.integer({ min: 0, max: 2 }) }), {
  minLength: 1,
  maxLength: 24,
});

describe('project', () => {
  it('is the projection of the tech doc: sx = (X - Y) * 0.7071 * T, sy = (X + Y) * 0.4082 * T - Z * 0.8165 * T', () => {
    const [sx, sy] = project({ x: 3, y: 1, z: 2 }, { tile: 10 });
    expect(sx).toBeCloseTo((3 - 1) * 0.7071 * 10, 6);
    expect(sy).toBeCloseTo((3 + 1) * 0.4082 * 10 - 2 * 0.8165 * 10, 6);
  });

  it('draws the ground rhombus exactly twice as wide as it is high under the 2:1 flag', () => {
    const wide = isoScreenBounds({ x: 0, y: 0, w: 4, h: 4 }, 0, { ratio: '2:1', tile: 10 });
    expect(wide.w / wide.h).toBeCloseTo(2, 6);
    const isoTrue = isoScreenBounds({ x: 0, y: 0, w: 4, h: 4 }, 0, { tile: 10 });
    expect(isoTrue.w / isoTrue.h).toBeCloseTo(ISO_RATIOS.true.kx / ISO_RATIOS.true.ky, 6);
  });

  it.each(['true', '2:1'] as const)('is invertible on the ground plane for every cell the packer produces (%s)', (ratio) => {
    fc.assert(
      fc.property(arbRows, fc.double({ min: 0, max: 64, noNaN: true }), (rows, z) => {
        for (const cell of packedCells(rows)) {
          const screen = project({ x: cell.x, y: cell.y, z }, { ratio, tile: 24 });
          const back = unproject(screen, z, { ratio, tile: 24 });
          expect(back.x).toBeCloseTo(cell.x, 6);
          expect(back.y).toBeCloseTo(cell.y, 6);
        }
      }),
      { numRuns: 25 },
    );
  });

  it.each(['true', '2:1'] as const)('keeps parallel grid lines parallel (%s)', (ratio) => {
    fc.assert(
      fc.property(fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 }), fc.integer({ min: 1, max: 20 }), (a, b, span) => {
        // Two rows of the lattice (Y = a, Y = b) walked over the same X span, and the
        // two columns at X = a, X = b: an affine map sends parallels to parallels, and
        // a renderer that loses that draws a grid that visibly bends.
        const dir = (from: { x: number; y: number }, to: { x: number; y: number }): number => {
          const [x0, y0] = project({ ...from, z: 0 }, { ratio, tile: 16 });
          const [x1, y1] = project({ ...to, z: 0 }, { ratio, tile: 16 });
          return Math.atan2(y1 - y0, x1 - x0);
        };
        expect(dir({ x: 0, y: a }, { x: span, y: a })).toBeCloseTo(dir({ x: 0, y: b }, { x: span, y: b }), 9);
        expect(dir({ x: a, y: 0 }, { x: a, y: span })).toBeCloseTo(dir({ x: b, y: 0 }, { x: b, y: span }), 9);
      }),
      { numRuns: 60 },
    );
  });

  it('raises a point by exactly Z * 0.8165 * T and moves it nowhere sideways', () => {
    const ground = project({ x: 2, y: 5, z: 0 }, { tile: 12 });
    const raised = project({ x: 2, y: 5, z: 3 }, { tile: 12 });
    expect(raised[0]).toBeCloseTo(ground[0], 9);
    expect(ground[1] - raised[1]).toBeCloseTo(3 * 0.8165 * 12, 6);
  });

  it('gives the four corners of a cell rectangle in top/right/bottom/left screen order', () => {
    const corners = isoCorners({ x: 0, y: 0, w: 2, h: 2 }, 0, { tile: 10 });
    expect(corners.top[1]).toBeLessThan(corners.left[1]);
    expect(corners.bottom[1]).toBeGreaterThan(corners.right[1]);
    expect(corners.left[0]).toBeLessThan(corners.right[0]);
    expect(corners.top[0]).toBeCloseTo(corners.bottom[0], 9);
  });
});
