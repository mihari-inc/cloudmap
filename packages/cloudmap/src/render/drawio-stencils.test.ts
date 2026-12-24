// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { KNOWN_KINDS } from '../model/kinds.js';
import { AWS4_GROUP_ICONS, AWS4_RESOURCE_ICONS, AWS4_SHAPES, AZURE2_IMAGES, GCP2_SHAPES, KUBERNETES_ICONS, stencilFamilyOf, stencilStyle } from './drawio-stencils.js';

const STENCIL_NAME = /^[a-z0-9_]+$/;

describe('draw.io stencil catalogue', () => {
  it('names every stencil in the grammar draw.io resolves', () => {
    for (const table of [AWS4_GROUP_ICONS, AWS4_RESOURCE_ICONS, AWS4_SHAPES, GCP2_SHAPES, KUBERNETES_ICONS]) {
      for (const [kind, name] of Object.entries(table)) {
        expect(KNOWN_KINDS, kind).toContain(kind);
        expect(name, kind).toMatch(STENCIL_NAME);
      }
    }
    for (const [kind, path] of Object.entries(AZURE2_IMAGES)) {
      expect(KNOWN_KINDS, kind).toContain(kind);
      expect(path, kind).toMatch(/^[a-z_]+\/[A-Za-z0-9_]+\.svg$/);
    }
  });

  it('keeps a kind in exactly one aws4 table', () => {
    const seen = new Set<string>();
    for (const table of [AWS4_GROUP_ICONS, AWS4_RESOURCE_ICONS, AWS4_SHAPES]) {
      for (const kind of Object.keys(table)) {
        expect(seen.has(kind), kind).toBe(false);
        seen.add(kind);
      }
    }
  });

  it('maps a provider id or a vendor icon prefix to a family', () => {
    expect(stencilFamilyOf('aws', 'lu:server')).toBe('aws4');
    expect(stencilFamilyOf(undefined, 'k8s:pod')).toBe('kubernetes');
    expect(stencilFamilyOf(undefined, 'gcp:compute-engine')).toBe('gcp2');
    expect(stencilFamilyOf('terraform', 'lu:box')).toBeUndefined();
    expect(stencilFamilyOf(undefined, 'lu:box')).toBeUndefined();
  });

  it('answers no style for a kind a family does not draw', () => {
    expect(stencilStyle('aws4', 'unknown', false)).toBeUndefined();
    expect(stencilStyle('kubernetes', 'k8s_pod', false)).toBe('shape=mxgraph.kubernetes.icon;prIcon=pod;');
    expect(stencilStyle('aws4', 'network', true)).toBe('shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.group_vpc;');
    expect(stencilStyle('aws4', 'instance', true)).toBeUndefined();
    expect(stencilStyle('gcp2', 'instance', false)).toBe('shape=mxgraph.gcp2.compute_engine;');
  });
});
