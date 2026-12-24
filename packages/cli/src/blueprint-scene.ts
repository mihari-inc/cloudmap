// SPDX-License-Identifier: MIT

/**
 * A `cloudmap.blueprint/v1` document as a drawable scene.
 *
 * NO LAYOUT PASS RUNS HERE, and that is the whole point of the format. A blueprint's
 * geometry is TOTAL — every resource has a box, stored in the document — so there is
 * nothing left for ELK to compute, and computing anything would move a box a human
 * placed on purpose. This module is therefore a translation, not a pipeline: box into
 * rect, resource into node, relationship into a straight connector.
 *
 * The one real conversion is the frame. A stored box is relative to its parent (roots
 * are absolute), which is the frame `toPositionMap` hands back after a layout run and
 * the frame a seeded document keeps; a `SceneGraph` is absolute, which is what every
 * renderer draws in. So a child's rect is its box plus its ancestors' origins.
 *
 * Every node comes out marked `origin: 'drawn'`: an authored document is an ASSERTION
 * from end to end (ADR-15), no agent observed any of it, and the SVG writer draws that
 * distinction rather than letting a drawing pass for an observation.
 */
import type { Blueprint, Box } from '@mihari/cloudmap/blueprint';
import { defaultIconProvider } from '@mihari/cloudmap/icons';
import { sceneBounds } from '@mihari/cloudmap/render';
import type { Rect, SceneEdge, SceneGraph, SceneNode } from '@mihari/cloudmap/render';

const ORIGIN = Object.freeze({ x: 0, y: 0 });

/** Zero-sized rect for a resource whose box a caller dropped; validation refuses that document. */
const EMPTY_BOX: Box = Object.freeze({ x: 0, y: 0, w: 0, h: 0 });

/**
 * Absolute rect of every resource, ancestors' origins accumulated.
 *
 * `parentId` is a tree in the model, but a hand-edited file can still carry a loop; the
 * chain being walked is passed down so a loop resolves at the canvas origin instead of
 * recursing forever. Validation reports the loop separately — this function's job is to
 * draw what it was given, not to judge it.
 */
export const absoluteRects = (doc: Blueprint): ReadonlyMap<string, Rect> => {
  const parentOf = new Map(doc.resources.map((resource) => [resource.id, resource.parentId]));
  const rects = new Map<string, Rect>();

  const place = (id: string, walking: ReadonlySet<string>): Rect => {
    const known = rects.get(id);
    if (known !== undefined) return known;
    const box = doc.geometry[id] ?? EMPTY_BOX;
    const parentId = parentOf.get(id) ?? null;
    const origin = parentId === null || walking.has(parentId) ? ORIGIN : place(parentId, new Set([...walking, id]));
    const rect: Rect = { x: origin.x + box.x, y: origin.y + box.y, w: box.w, h: box.h };
    rects.set(id, rect);
    return rect;
  };

  for (const resource of doc.resources) place(resource.id, new Set());
  return rects;
};

/** Containment depth of every resource, 0 for a root. */
export const depths = (doc: Blueprint): ReadonlyMap<string, number> => {
  const parentOf = new Map(doc.resources.map((resource) => [resource.id, resource.parentId]));
  const depthOf = (id: string, walking: ReadonlySet<string>): number => {
    const parentId = parentOf.get(id) ?? null;
    return parentId === null || walking.has(parentId) ? 0 : 1 + depthOf(parentId, new Set([...walking, id]));
  };
  return new Map(doc.resources.map((resource) => [resource.id, depthOf(resource.id, new Set())]));
};

const centreOf = (rect: Rect): readonly [number, number] => [rect.x + rect.w / 2, rect.y + rect.h / 2];

/**
 * The scene an authored document draws. Deterministic: nodes are ordered by depth then
 * id and edges by key, exactly as the layout pipeline orders its own, so two runs over
 * one document write the same bytes.
 */
export const blueprintScene = (doc: Blueprint): SceneGraph => {
  const rects = absoluteRects(doc);
  const depthOf = depths(doc);

  const nodes: readonly SceneNode[] = doc.resources
    .map((resource) => ({
      id: resource.id,
      kind: resource.kind,
      rect: rects.get(resource.id) ?? { ...EMPTY_BOX },
      depth: depthOf.get(resource.id) ?? 0,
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
      return from === undefined || to === undefined
        ? []
        : [
            {
              id: relationship.key,
              from: relationship.from,
              to: relationship.to,
              kind: relationship.type,
              // Nothing routed these: a blueprint stores boxes, never edge paths.
              points: [centreOf(from), centreOf(to)],
              confidence: relationship.confidence,
            },
          ];
    });

  return {
    nodes,
    edges,
    // Zone bands are an observed fact about an estate; an authored canvas has none.
    bands: [],
    bounds: sceneBounds(nodes),
    projection: doc.projection ?? '2d',
  };
};
