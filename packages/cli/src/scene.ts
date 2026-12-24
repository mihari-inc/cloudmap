// SPDX-License-Identifier: MIT

/**
 * Turning a file into a scene, shared by `layout`, `render` and `serve`.
 *
 * A file is one of three documents: a `cloudmap.snapshot/v1` snapshot — laid out
 * here — a `cloudmap.scene/v1` document a previous `layout` run produced, which is
 * used as it is so a scene can be rendered without laying it out again, or a
 * `cloudmap.blueprint/v1` authored document, which carries its own total geometry
 * and is therefore translated rather than laid out (see `./blueprint-scene.ts`).
 *
 * Accepting the third here is what keeps `serve` honest about the format: the blank
 * canvas is the paid part of the product, so the documents it edits have to be
 * viewable from the open-source CLI with no account, through the same verbs as an
 * observation.
 */
import { SNAPSHOT_SCHEMA, validateSnapshot } from '@mihari/cloudmap';
import type { Snapshot, View } from '@mihari/cloudmap';
import { BLUEPRINT_SCHEMA, validateBlueprint } from '@mihari/cloudmap/blueprint';
import { layout } from '@mihari/cloudmap/layout';
import type { LayoutStats } from '@mihari/cloudmap/layout';
import { SCENE_JSON_SCHEMA } from '@mihari/cloudmap/render';
import type { SceneGraph } from '@mihari/cloudmap/render';

import { blueprintScene } from './blueprint-scene.js';
import { CliError } from './errors.js';
import { readJsonFile } from './files.js';

/** The document is neither a snapshot nor a scene. */
export const E_INPUT_UNKNOWN = 'E_INPUT_UNKNOWN';
/** The document says it is a scene but does not have a scene's shape. */
export const E_SCENE_INVALID = 'E_SCENE_INVALID';

/** A scene with what is known about where it came from. */
export interface LoadedScene {
  readonly scene: SceneGraph;
  /** The snapshot the scene was laid out from; absent when the input was already a scene. */
  readonly snapshot?: Snapshot;
  /** `Snapshot.id` when the input was a snapshot. */
  readonly snapshotId?: string;
  /** Layout statistics when this run laid the scene out. */
  readonly stats?: LayoutStats;
  /** `true` when a view was asked for but the input carries its own geometry already. */
  readonly viewIgnored?: boolean;
  /** `true` when the input was an authored `cloudmap.blueprint/v1` document. */
  readonly blueprint?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Structural check of a parsed scene document; throws rather than trusting the file. */
export const asSceneGraph = (value: unknown): SceneGraph => {
  const ok =
    isRecord(value) &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.edges) &&
    Array.isArray(value.bands) &&
    isRecord(value.bounds) &&
    typeof value.projection === 'string';
  if (!ok) throw new CliError(E_SCENE_INVALID, `document claims to be ${SCENE_JSON_SCHEMA} but has no scene in it`);
  return value as unknown as SceneGraph;
};

/**
 * Lays a snapshot out and returns the scene to draw.
 *
 * @param snapshot - An already-validated snapshot.
 * @param view - Filter and Group By to lay it out with.
 */
export const sceneOfSnapshot = async (snapshot: Snapshot, view?: View | undefined): Promise<LoadedScene> => {
  const result = await layout({
    resources: snapshot.resources,
    relationships: snapshot.relationships,
    ...(view === undefined ? {} : { view }),
  });
  return { scene: result.scene, snapshot, snapshotId: snapshot.id, stats: result.stats };
};

/**
 * Reads a snapshot or a scene document and returns the scene to draw.
 *
 * @param path - The document to read.
 * @param view - Filter and Group By to lay the snapshot out with. A scene is
 * already laid out, so a view given for one is reported back as `viewIgnored`
 * rather than silently dropped.
 */
export const loadScene = async (path: string, view?: View | undefined): Promise<LoadedScene> => {
  const document = await readJsonFile(path);
  const schema = isRecord(document) ? document.schema : undefined;

  if (schema === SCENE_JSON_SCHEMA) {
    const scene = asSceneGraph(isRecord(document) ? document.scene : undefined);
    return view === undefined ? { scene } : { scene, viewIgnored: true };
  }
  if (schema === BLUEPRINT_SCHEMA) {
    // Total geometry: a view would re-lay-out boxes the author placed, so it is
    // reported back as ignored rather than quietly applied.
    const scene = blueprintScene(validateBlueprint(document));
    return { scene, blueprint: true, ...(view === undefined ? {} : { viewIgnored: true }) };
  }
  if (schema === SNAPSHOT_SCHEMA) return await sceneOfSnapshot(validateSnapshot(document), view);
  throw new CliError(
    E_INPUT_UNKNOWN,
    `${path} is none of a ${SNAPSHOT_SCHEMA} snapshot, a ${SCENE_JSON_SCHEMA} scene or a ${BLUEPRINT_SCHEMA} document`,
  );
};

/** One-line summary of a layout run, for stderr. */
export const describeLayout = (stats: LayoutStats): string =>
  `laid out ${String(stats.visibleNodes)} nodes (${String(stats.summaryNodes)} summaries, ${String(stats.hiddenNodes)} hidden) with ${stats.engine}, strategy ${stats.strategy}`;
