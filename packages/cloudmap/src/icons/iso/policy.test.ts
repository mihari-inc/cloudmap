// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isoCorners } from '../../render/iso/project.js';
import { PROJECTABLE_ICON_SETS, isoIconMatrix, isoIconPlacement } from './policy.js';

describe('isoIconPlacement', () => {
  it('projects the artwork cloudmap draws and the Kubernetes set it ships with its licence', () => {
    expect(isoIconPlacement('k8s:pod')).toBe('projected');
    expect(isoIconPlacement('cm:tile')).toBe('projected');
    expect(isoIconPlacement('iso:cube')).toBe('projected');
    expect([...PROJECTABLE_ICON_SETS].sort()).toEqual(['cm', 'iso', 'k8s']);
  });

  it('billboards every icon set somebody else drew, bundled or registered at runtime', () => {
    // Skewing another project's artwork onto a face makes a derivative of it. A
    // billboard is the unmodified drawing, placed - which is not a derivative.
    for (const ref of ['lu:box', 'cb:gateway', 'aws:ec2', 'azure:vm', 'gcp:run', 'acme:thing']) {
      expect(isoIconPlacement(ref), ref).toBe('billboard');
    }
  });

  it('billboards a malformed ref rather than guessing what set it came from', () => {
    for (const ref of ['', 'nocolon', ':leading', 'UPPER:case']) expect(isoIconPlacement(ref), ref).toBe('billboard');
  });
});

describe('isoIconMatrix', () => {
  const apply = (matrix: string, x: number, y: number): readonly [number, number] => {
    const [a, b, c, d, e, f] = (/matrix\(([^)]*)\)/.exec(matrix)?.[1] ?? '').split(' ').map(Number) as number[];
    return [(a ?? 0) * x + (c ?? 0) * y + (e ?? 0), (b ?? 0) * x + (d ?? 0) * y + (f ?? 0)];
  };

  it('lays the icon square exactly onto the top face of the box it decorates', () => {
    const rect = { x: 4, y: 2, w: 3, h: 3 };
    const options = { tile: 12 } as const;
    const size = 24;
    const matrix = isoIconMatrix(rect, 28, size, options);
    const corners = isoCorners(rect, 28, options);
    const [tx, ty] = apply(matrix, 0, 0);
    expect(tx).toBeCloseTo(corners.top[0], 6);
    expect(ty).toBeCloseTo(corners.top[1], 6);
    const [rx, ry] = apply(matrix, size, 0);
    expect(rx).toBeCloseTo(corners.right[0], 6);
    expect(ry).toBeCloseTo(corners.right[1], 6);
    const [bx, by] = apply(matrix, size, size);
    expect(bx).toBeCloseTo(corners.bottom[0], 6);
    expect(by).toBeCloseTo(corners.bottom[1], 6);
  });

  it('is a pure matrix: no rotation of the glyph, no scale of zero, and stable text', () => {
    const rect = { x: 0, y: 0, w: 2, h: 2 };
    expect(isoIconMatrix(rect, 0, 24, {})).toBe(isoIconMatrix(rect, 0, 24, {}));
    expect(isoIconMatrix(rect, 0, 24, {})).toMatch(/^matrix\((-?[\d.]+ ){5}-?[\d.]+\)$/);
  });
});
