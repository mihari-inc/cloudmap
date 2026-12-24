// SPDX-License-Identifier: MIT

/**
 * The authored-document half: the second lazy chunk, fetched only when someone presses
 * "Open as blueprint" or drops a `cloudmap.blueprint/v1` file. Keeping it out of
 * `engine.ts` is what lets the common path — drop a tfstate, look at it — stay small.
 *
 * A blueprint's geometry is TOTAL: every resource carries its own box, so there is no
 * layout pass here and elkjs is never touched. That is a translation, not a pipeline,
 * and it mirrors `packages/cli/src/blueprint-scene.ts` — the CLI keeps that module
 * private, so the twenty lines below are the honest cost of not widening the engine's
 * public surface for a demo page.
 */
import { seedBlueprint, validateBlueprint } from '../../packages/cloudmap/dist/blueprint.js';
import type { Blueprint, Box } from '../../packages/cloudmap/dist/blueprint.js';
import { defaultIconProvider } from '../../packages/cloudmap/dist/icons.js';
import { sceneBounds } from '../../packages/cloudmap/dist/render.js';
import { renderSvg } from '../../packages/cloudmap/dist/render.js';
import type { Rect, SceneEdge, SceneGraph, SceneNode } from '../../packages/cloudmap/dist/render.js';
import type { PositionMap } from '../../packages/cloudmap/dist/layout.js';
import type { Snapshot } from '../../packages/cloudmap/dist/index.js';

import type { Analysis } from './engine.js';

const ORIGIN = Object.freeze({ x: 0, y: 0 });
const EMPTY_BOX: Box = Object.freeze({ x: 0, y: 0, w: 0, h: 0 });

/** Absolute rect of every resource: a stored box is relative to its parent, a scene is not. */
const absoluteRects = (doc: Blueprint): ReadonlyMap<string, Rect> => {
  const parentOf = new Map(doc.resources.map((resource) => [resource.id, resource.parentId]));
  const rects = new Map<string, Rect>();
  const place = (id: string, walking: ReadonlySet<string>): Rect => {
    const known = rects.get(id);
    if (known !== undefined) return known;
    const box = doc.geometry[id] ?? EMPTY_BOX;
    const parentId = parentOf.get(id) ?? null;
    // A hand-edited file can carry a parent loop; resolve it at the origin rather than recurse forever.
    const origin = parentId === null || walking.has(parentId) ? ORIGIN : place(parentId, new Set([...walking, id]));
    const rect: Rect = { x: origin.x + box.x, y: origin.y + box.y, w: box.w, h: box.h };
    rects.set(id, rect);
    return rect;
  };
  for (const resource of doc.resources) place(resource.id, new Set());
  return rects;
};

const depthOf = (doc: Blueprint): ReadonlyMap<string, number> => {
  const parentOf = new Map(doc.resources.map((resource) => [resource.id, resource.parentId]));
  const walk = (id: string, walking: ReadonlySet<string>): number => {
    const parentId = parentOf.get(id) ?? null;
    return parentId === null || walking.has(parentId) ? 0 : 1 + walk(parentId, new Set([...walking, id]));
  };
  return new Map(doc.resources.map((resource) => [resource.id, walk(resource.id, new Set())]));
};

const centreOf = (rect: Rect): readonly [number, number] => [rect.x + rect.w / 2, rect.y + rect.h / 2];

/** The scene an authored document draws. Every node is `origin: 'drawn'` — nobody observed it. */
export const blueprintScene = (doc: Blueprint): SceneGraph => {
  const rects = absoluteRects(doc);
  const depths = depthOf(doc);
  const nodes: readonly SceneNode[] = doc.resources
    .map((resource) => ({
      id: resource.id,
      kind: resource.kind,
      rect: rects.get(resource.id) ?? { ...EMPTY_BOX },
      depth: depths.get(resource.id) ?? 0,
      parentId: resource.parentId,
      icon: defaultIconProvider.resolve({
        provider: resource.provider,
        type: resource.type,
        kind: resource.kind,
        category: resource.category,
      }).ref,
      label: resource.name,
      badges: [],
      origin: 'drawn' as const,
    }))
    .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));

  const edges: readonly SceneEdge[] = [...doc.relationships]
    .sort((a, b) => a.key.localeCompare(b.key))
    .flatMap((relationship): readonly SceneEdge[] => {
      const from = rects.get(relationship.from);
      const to = rects.get(relationship.to);
      if (from === undefined || to === undefined) return [];
      return [
        {
          id: relationship.key,
          from: relationship.from,
          to: relationship.to,
          kind: relationship.type,
          points: [centreOf(from), centreOf(to)],
          confidence: relationship.confidence,
        },
      ];
    });

  return { nodes, edges, bands: [], bounds: sceneBounds(nodes), projection: doc.projection ?? '2d' };
};

/** A dropped `.blueprint.json`, validated then drawn exactly where its author put things. */
export const blueprintAnalysis = (document: unknown): Analysis => {
  const doc = validateBlueprint(document);
  const scene = blueprintScene(doc);
  return {
    kind: 'blueprint',
    scene,
    svg: renderSvg(scene, { title: doc.name, blueprint: true }),
    nodeCount: scene.nodes.length,
    redactions: [],
    secrets: [],
    document,
  };
};

/**
 * "Open as blueprint": the observation becomes an authored document seeded at the boxes
 * the layout just produced, so the first thing the author sees is the diagram they were
 * already looking at rather than a grid.
 */
export const seedFrom = async (snapshot: Snapshot, positions: PositionMap, name: string): Promise<Blueprint> => {
  return await seedBlueprint({
    from: 'tfstate',
    name,
    source: { resources: snapshot.resources, relationships: snapshot.relationships },
    positions,
    ref: snapshot.ref ?? snapshot.id,
  });
};
