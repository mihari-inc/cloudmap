// SPDX-License-Identifier: MIT

/**
 * Test-only helpers of the layout module: a compact estate builder, the layout
 * fixture loader and SceneGraph invariant assertions. Not exported from the
 * package.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { makeRelationship, makeResource } from '../graph/testing.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import { intersects } from './bands.js';
import type { Point } from './geometry.js';
import type { Rect, SceneGraph } from '../render/scene.js';

const FIXTURES_DIR = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));

/** Loads a fixture by repository-relative path (`layout/vpc-2az-cross-az-cycle.json`). */
export const loadLayoutFixture = (relativePath: string): Snapshot =>
  JSON.parse(readFileSync(`${FIXTURES_DIR}${relativePath}`, 'utf8')) as Snapshot;

/**
 * `true` when the fixture is on disk. The synthetic perf estates are megabytes
 * of regenerable data and are therefore not committed, so the tests that read
 * them stand down instead of failing on a fresh checkout.
 */
export const layoutFixtureExists = (relativePath: string): boolean => existsSync(`${FIXTURES_DIR}${relativePath}`);

/** One line of {@link buildEstate}: a resource with a parent and an optional zone. */
export interface EstateSpec {
  readonly id: string;
  readonly kind: string;
  readonly parent?: string;
  readonly zone?: string;
  readonly name?: string;
}

/** Builds a small AWS estate from compact specs; ids are the spec ids. */
export const buildEstate = (specs: readonly EstateSpec[]): Resource[] =>
  specs.map((spec) =>
    makeResource({
      id: spec.id,
      provider: 'aws',
      type: `AWS::Test::${spec.kind}`,
      kind: spec.kind,
      name: spec.name ?? spec.id,
      parentId: spec.parent ?? null,
      scope: { provider: 'aws', account: 'acct', region: 'eu-west-1' },
      ...(spec.zone === undefined ? {} : { placement: { zone: spec.zone } }),
    }),
  );

/** A `routes_to` edge between two ids. */
export const edge = (from: string, to: string, type = 'routes_to'): Relationship => makeRelationship(type, from, to);

const contains = (outer: Rect, inner: Rect): boolean =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.w <= outer.x + outer.w + 0.5 &&
  inner.y + inner.h <= outer.y + outer.h + 0.5;

/** How far a drawn edge end may sit from the rectangle of the node it names. */
const EDGE_ATTACH_TOLERANCE = 1;

/** Distance from a point to a rectangle; 0 when the point is on or inside it. */
const distanceToRect = (point: Point, rect: Rect): number =>
  Math.hypot(
    Math.max(rect.x - point[0], 0, point[0] - (rect.x + rect.w)),
    Math.max(rect.y - point[1], 0, point[1] - (rect.y + rect.h)),
  );

/** Edges drawn away from the nodes they claim to connect, and edges drawn twice. */
const edgeViolations = (scene: SceneGraph, byId: ReadonlyMap<string, { readonly rect: Rect }>): string[] => {
  const seen = new Set<string>();
  return scene.edges.flatMap((e) => {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    const first = e.points[0];
    const last = e.points[e.points.length - 1];
    const key = `${e.kind}|${e.from}|${e.to}`;
    const duplicate = seen.has(key) ? [`edge ${e.id}: ${e.kind} ${e.from} -> ${e.to} drawn twice`] : [];
    seen.add(key);
    const loop = e.from === e.to ? [`edge ${e.id}: connects ${e.from} to itself`] : [];
    if (from === undefined || to === undefined || first === undefined || last === undefined) return [...duplicate, ...loop];
    const gap = Math.max(distanceToRect(first, from.rect), distanceToRect(last, to.rect));
    const detached = gap > EDGE_ATTACH_TOLERANCE ? [`edge ${e.id}: ends ${gap.toFixed(1)}px away from the nodes it connects`] : [];
    return [...duplicate, ...loop, ...detached];
  });
};

/** Bands that escape their container or assert a zone over another zone's band. */
const bandViolations = (scene: SceneGraph, byId: ReadonlyMap<string, { readonly rect: Rect }>): string[] => {
  const escaped = scene.bands.flatMap((band) => {
    const container = byId.get(band.containerId);
    if (container === undefined) return [`band ${band.zone}: unknown container ${band.containerId}`];
    return contains(container.rect, band.rect) ? [] : [`band ${band.zone} escapes ${band.containerId}`];
  });
  const overlapping = scene.bands.flatMap((band, index) =>
    scene.bands
      .slice(index + 1)
      .filter((other) => other.containerId === band.containerId && intersects(band.rect, other.rect))
      .map((other) => `bands ${band.zone} and ${other.zone} of ${band.containerId} overlap`),
  );
  return [...escaped, ...overlapping];
};

/** Every invariant violation of a scene, as human-readable strings (empty = valid). */
export const sceneViolations = (scene: SceneGraph): string[] => {
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const missing = scene.edges.flatMap((e) => [
    ...(byId.has(e.from) ? [] : [`edge ${e.id}: unknown source ${e.from}`]),
    ...(byId.has(e.to) ? [] : [`edge ${e.id}: unknown target ${e.to}`]),
  ]);
  const orphans = scene.nodes.flatMap((n) =>
    n.parentId !== null && !byId.has(n.parentId) ? [`node ${n.id}: unknown parent ${n.parentId}`] : [],
  );
  const escaped = scene.nodes.flatMap((n) => {
    const parent = n.parentId === null ? undefined : byId.get(n.parentId);
    return parent !== undefined && !contains(parent.rect, n.rect) ? [`node ${n.id} escapes ${parent.id}`] : [];
  });
  const outside = scene.nodes.flatMap((n) => (contains(scene.bounds, n.rect) ? [] : [`node ${n.id} outside bounds`]));
  const shortEdges = scene.edges.flatMap((e) => (e.points.length >= 2 ? [] : [`edge ${e.id}: ${e.points.length} points`]));
  const siblings = scene.nodes.flatMap((n, index) =>
    scene.nodes
      .slice(index + 1)
      .filter((other) => other.parentId === n.parentId && intersects(n.rect, other.rect))
      .map((other) => `nodes ${n.id} and ${other.id} overlap`),
  );
  return [...missing, ...orphans, ...escaped, ...outside, ...shortEdges, ...siblings, ...edgeViolations(scene, byId), ...bandViolations(scene, byId)];
};
