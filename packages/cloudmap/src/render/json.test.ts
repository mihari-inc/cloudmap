// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import { SCENE_JSON_SCHEMA, renderJson, sceneToJsonValue } from './json.js';
import { hostileScene, sceneFromSnapshot, withDrawnNodes } from './testing.js';

const scene = sceneFromSnapshot(loadSnapshotFixture('k8s-cluster'));

describe('renderJson', () => {
  it('emits the scene under a versioned schema id', () => {
    const parsed = JSON.parse(renderJson(scene, { snapshotId: 'snap-1' })) as Record<string, unknown>;
    expect(parsed['schema']).toBe(SCENE_JSON_SCHEMA);
    expect(parsed['snapshot']).toBe('snap-1');
    expect((parsed['scene'] as { nodes: unknown[] }).nodes).toHaveLength(scene.nodes.length);
  });

  it('round-trips every node, edge and band without losing a field', () => {
    const parsed = JSON.parse(renderJson(scene)) as { scene: { nodes: unknown[]; edges: unknown[]; bands: unknown[]; bounds: unknown } };
    const plain = JSON.parse(JSON.stringify(scene)) as typeof parsed.scene;
    const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
    expect(parsed.scene.nodes).toEqual((plain.nodes as Array<{ id: string }>).sort(byId));
    expect(parsed.scene.edges).toEqual((plain.edges as Array<{ id: string }>).sort(byId));
    expect(parsed.scene.bands).toHaveLength(plain.bands.length);
    expect(parsed.scene.bounds).toEqual(plain.bounds);
  });

  it('sorts keys so equal scenes serialise byte-identically whatever the key order', () => {
    const shuffled = {
      ...scene,
      nodes: scene.nodes.map((node) => Object.fromEntries(Object.entries(node).reverse()) as (typeof scene.nodes)[number]),
    };
    expect(renderJson(shuffled)).toBe(renderJson(scene));
    expect(renderJson(scene)).toBe(renderJson(scene));
  });

  it('does not depend on the order of the node and edge arrays', () => {
    expect(renderJson({ ...scene, nodes: [...scene.nodes].reverse(), edges: [...scene.edges].reverse() })).toBe(renderJson(scene));
  });

  it('pretty-prints on request and stays compact by default', () => {
    expect(renderJson(scene)).not.toContain('\n');
    expect(renderJson(scene, { pretty: true })).toContain('\n');
  });

  it('carries hostile host strings as data, byte-exact and never as markup', () => {
    const hostile = hostileScene();
    const json = renderJson(hostile);
    const parsed = JSON.parse(json) as { scene: { nodes: Array<{ id: string; label: string }> } };
    const labels = new Map(parsed.scene.nodes.map((node) => [node.id, node.label]));
    for (const node of hostile.nodes) expect(labels.get(node.id)).toBe(node.label);
    expect(json).not.toContain('\n');
  });

  it('sceneToJsonValue returns a plain, frozen-input-safe value', () => {
    const value = sceneToJsonValue(scene);
    expect(Object.keys(value)).toEqual(['bands', 'bounds', 'edges', 'nodes', 'projection']);
    expect(scene.nodes[0]).toBeDefined();
  });
});

describe('renderJson — a drawing stays a drawing through the JSON export', () => {
  it('keeps the drawn marker, which is what stops a re-render of the document from losing it', () => {
    const drawn = withDrawnNodes(scene);
    const parsed = JSON.parse(renderJson(drawn)) as { scene: { nodes: Array<{ id: string; origin?: string }> } };
    const origins = new Map(parsed.scene.nodes.map((node) => [node.id, node.origin]));
    for (const node of drawn.nodes) expect(origins.get(node.id), node.id).toBe(node.origin);
    expect([...origins.values()].filter((origin) => origin === 'drawn').length).toBeGreaterThan(0);
  });

  it('writes no marker at all for an observed scene, so an observation is byte-identical', () => {
    expect(renderJson(scene)).not.toContain('origin');
  });
});
