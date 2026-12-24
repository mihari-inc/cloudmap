// SPDX-License-Identifier: MIT

/**
 * Group By: the viewer owns no layout engine. Changing the grouping delegates to a
 * host-supplied async function — Mihari runs `./layout` in a Web Worker, the CLI
 * runs it in-process — and the viewer only swaps the scene it draws when the answer
 * is still the one the user asked for. Superseded runs are dropped, never applied.
 */
import { CloudmapError } from '../errors.js';
import type { GroupKey } from '../model/view.js';
import type { SceneGraph } from '../render/scene.js';

/** `groupBy()` was called on a viewer created without a `relayout` function. */
export const E_VIEW_RELAYOUT_UNAVAILABLE = 'E_VIEW_RELAYOUT_UNAVAILABLE';

/** What the host is asked to lay out again. */
export interface GroupByRequest {
  /** The requested grouping, `null` for the natural containment tree. */
  readonly key: GroupKey | null;
  /** The scene currently drawn; never mutated. */
  readonly scene: SceneGraph;
  /** Aborted when a newer request supersedes this one, or the viewer is destroyed. */
  readonly signal: AbortSignal;
}

/** The host's re-layout function. */
export type RelayoutFn = (request: GroupByRequest) => Promise<SceneGraph>;

/** Outcome of one {@link GroupByController.run}. */
export interface GroupByResult {
  readonly key: GroupKey | null;
  /**
   * The scene produced, `null` when the controller was already destroyed or when
   * the host rejected the aborted request instead of resolving it.
   */
  readonly scene: SceneGraph | null;
  /** `false` when the run was superseded or the controller destroyed before it landed. */
  readonly applied: boolean;
}

/** Options of {@link createGroupByController}. */
export interface GroupByControllerOptions {
  /** The scene currently drawn, read at the start of every run. */
  readonly scene: () => SceneGraph;
  /** Draws the scene the host produced. */
  readonly apply: (scene: SceneGraph, key: GroupKey | null) => void;
  /** The host re-layout; without it {@link GroupByController.run} rejects. */
  readonly relayout?: RelayoutFn | undefined;
}

/** Imperative handle over the grouping of one viewer. */
export interface GroupByController {
  /** The grouping currently drawn. */
  key(): GroupKey | null;
  /** Asks the host for a new layout and swaps the scene when it is still current. */
  run(key: GroupKey | null): Promise<GroupByResult>;
  /** Aborts the in-flight request; later runs resolve without applying anything. */
  destroy(): void;
}

/**
 * Builds the Group By controller of one viewer.
 *
 * @param options - Scene accessor, apply hook and the host re-layout function.
 */
export const createGroupByController = (options: GroupByControllerOptions): GroupByController => {
  let key: GroupKey | null = null;
  let sequence = 0;
  let pending: AbortController | undefined;
  let destroyed = false;

  const run = async (requested: GroupKey | null): Promise<GroupByResult> => {
    if (destroyed) return { key: requested, scene: null, applied: false };
    const { relayout } = options;
    if (relayout === undefined) {
      throw new CloudmapError(E_VIEW_RELAYOUT_UNAVAILABLE, 'This viewer was created without a relayout function: pass createViewer(…, { relayout }) to change the grouping.');
    }
    pending?.abort();
    const aborter = new AbortController();
    pending = aborter;
    sequence += 1;
    const token = sequence;
    let scene: SceneGraph;
    try {
      scene = await relayout({ key: requested, scene: options.scene(), signal: aborter.signal });
    } catch (error: unknown) {
      // A host that honours the AbortSignal rejects when we supersede or destroy
      // it; that is our own doing, not a failure the caller has to handle.
      if (destroyed || token !== sequence) return { key: requested, scene: null, applied: false };
      throw error;
    }
    if (destroyed || token !== sequence) return { key: requested, scene, applied: false };
    key = requested;
    options.apply(scene, requested);
    return { key: requested, scene, applied: true };
  };

  return {
    key: () => key,
    run,
    destroy: () => {
      destroyed = true;
      pending?.abort();
      pending = undefined;
    },
  };
};
