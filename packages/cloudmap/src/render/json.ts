// SPDX-License-Identifier: MIT

/**
 * JSON export of a scene: the same drawable graph the SVG serializer consumes,
 * as a stable document. Object keys are sorted and the node/edge/band arrays are
 * ordered by id, so two runs on equal scenes produce identical bytes whatever
 * order the layout emitted them in.
 */
import type { SceneGraph } from './scene.js';

/** Schema id carried by every exported document. */
export const SCENE_JSON_SCHEMA = 'cloudmap.scene/v1';

/** Options of {@link renderJson}. */
export interface JsonOptions {
  /** `Snapshot.id` the scene was laid out from, kept alongside the scene. */
  readonly snapshotId?: string | undefined;
  /** Indents the output with two spaces (default `false`: one compact line). */
  readonly pretty?: boolean | undefined;
}

type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Recursively rebuilds a value with its object keys sorted; arrays keep their order. */
const sortKeys = (value: unknown): JsonValue => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== 'object') return value as JsonValue;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => byString(a, b));
  return Object.fromEntries(entries.map(([key, item]) => [key, sortKeys(item)]));
};

/** The scene as a plain, key-sorted JSON value with its arrays in id order. */
export const sceneToJsonValue = (scene: SceneGraph): { readonly [key: string]: JsonValue } => {
  const ordered = {
    nodes: [...scene.nodes].sort((a, b) => byString(a.id, b.id)),
    edges: [...scene.edges].sort((a, b) => byString(a.id, b.id)),
    bands: [...scene.bands].sort((a, b) => byString(`${a.containerId}|${a.zone}`, `${b.containerId}|${b.zone}`)),
    bounds: scene.bounds,
    projection: scene.projection,
  };
  return sortKeys(ordered) as { readonly [key: string]: JsonValue };
};

/**
 * Serialises a scene as a stable JSON document.
 *
 * @param scene - Layout output; never mutated.
 * @param options - Document metadata and formatting.
 * @returns `{ schema, scene, snapshot? }` as JSON text.
 */
export const renderJson = (scene: SceneGraph, options: JsonOptions = {}): string => {
  const document = sortKeys({
    schema: SCENE_JSON_SCHEMA,
    scene: sceneToJsonValue(scene),
    ...(options.snapshotId === undefined ? {} : { snapshot: options.snapshotId }),
  });
  return options.pretty === true ? `${JSON.stringify(document, null, 2)}\n` : JSON.stringify(document);
};
