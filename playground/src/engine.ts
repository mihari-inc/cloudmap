// SPDX-License-Identifier: MIT

/**
 * The working half of the playground, kept out of the first paint.
 *
 * `main.ts` imports this module dynamically on the first drop, so the bytes that
 * matter — the IaC importers, the layout pipeline, the SVG writer — and the elkjs
 * Web Worker behind them are downloaded only once there is a file to look at.
 *
 * The engine is taken from the package's own build output (`packages/cloudmap/dist`)
 * rather than through an alias to `src`: the playground is one more consumer of the
 * artefact `pnpm -r build` produces, and an alias would let a broken build render
 * here anyway. The worker comes in through Vite's `?worker` suffix, which is wiring
 * (1) of the README — the only form Vite can resolve.
 */
import { validateSnapshot } from '../../packages/cloudmap/dist/index.js';
import type { Snapshot } from '../../packages/cloudmap/dist/index.js';
import { importTerraform } from '../../packages/cloudmap/dist/iac.js';
import type { Redaction } from '../../packages/cloudmap/dist/index.js';
import { createWebRunner, layout } from '../../packages/cloudmap/dist/layout.js';
import type { ElkRunner, PositionMap } from '../../packages/cloudmap/dist/layout.js';
import { renderSvg } from '../../packages/cloudmap/dist/render.js';
import type { SceneGraph } from '../../packages/cloudmap/dist/render.js';
import LayoutWorker from '../../packages/cloudmap/dist/layout-worker.js?worker';

/**
 * Redaction reasons that mean *a secret was taken out*, as opposed to
 * `not_allowlisted` / `raw_cap`, which mean *an attribute was not carried over*.
 * The headline counts only these: calling an unlisted `tags` field a secret would
 * inflate the number that makes the whole argument, and a number a stranger can
 * disprove by reading the list underneath is worse than no number.
 */
export const SECRET_REASONS: readonly string[] = Object.freeze([
  'sensitive_path',
  'sensitive_key',
  'env_value',
  'secret_pattern',
  'high_entropy',
]);

/** What one dropped file produced. */
export interface Analysis {
  readonly kind: 'terraform' | 'snapshot' | 'blueprint';
  readonly svg: string;
  readonly scene: SceneGraph;
  readonly nodeCount: number;
  readonly redactions: readonly Redaction[];
  /** Redactions whose reason is in {@link SECRET_REASONS}. */
  readonly secrets: readonly Redaction[];
  /** Present for the two observation formats; absent for an authored blueprint. */
  readonly snapshot?: Snapshot;
  /**
   * The layout's own `id -> parent-relative box` map. A blueprint stores boxes in that
   * frame, so seeding from it keeps every resource where the diagram put it; the scene's
   * rects are absolute and would nest each child at its grandparent's offset.
   */
  readonly positions?: PositionMap;
  /** The parsed document, so the blueprint chunk does not re-read the file. */
  readonly document: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One worker for the life of the tab: spawning elkjs per drop would re-download nothing but still re-boot GWT. */
let runner: ElkRunner | undefined;
const sharedRunner = (): ElkRunner => (runner ??= createWebRunner({ createWorker: () => new LayoutWorker() }));

/** Lays a snapshot out off the main thread and draws it. */
const draw = async (snapshot: Snapshot, title: string): Promise<{ scene: SceneGraph; svg: string; positions: PositionMap }> => {
  const result = await layout({ resources: snapshot.resources, relationships: snapshot.relationships }, { runner: sharedRunner() });
  return { scene: result.scene, positions: result.positions, svg: renderSvg(result.scene, { title, snapshotId: snapshot.id }) };
};

/** Draws an authored blueprint, whose geometry is total — see `./blueprint.ts`. */
const drawBlueprint = async (document: unknown): Promise<Analysis> => {
  const { blueprintAnalysis } = await import('./blueprint.js');
  return blueprintAnalysis(document);
};

/**
 * Turns the text of a dropped file into everything the page shows.
 *
 * @param text the file's contents; parsed here so a malformed file is a sentence, not a stack.
 * @throws Error with a message meant for a human when the document is none of the accepted shapes.
 */
export const analyse = async (text: string): Promise<Analysis> => {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON. Terraform state and plans are JSON; HCL (.tf) is not.');
  }

  const schema = isRecord(document) ? document['schema'] : undefined;
  if (typeof schema === 'string' && schema.includes('blueprint')) return await drawBlueprint(document);

  if (typeof schema === 'string' && schema.includes('snapshot')) {
    const snapshot = validateSnapshot(document);
    const drawn = await draw(snapshot, 'Cloud map');
    return { kind: 'snapshot', ...drawn, nodeCount: drawn.scene.nodes.length, redactions: [], secrets: [], snapshot, document };
  }

  const { snapshot, redactions } = await importTerraform(document);
  const drawn = await draw(snapshot, 'Cloud map');
  return {
    kind: 'terraform',
    ...drawn,
    nodeCount: drawn.scene.nodes.length,
    redactions,
    secrets: redactions.filter((redaction) => SECRET_REASONS.includes(redaction.reason)),
    snapshot,
    document,
  };
};
