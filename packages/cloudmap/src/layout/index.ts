// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/layout` - the layout pipeline.
 *
 * ```ts
 * import { layout } from '@mihari/cloudmap/layout';
 *
 * const { scene, positions, stats } = await layout(
 *   { resources, relationships, view },
 *   { previousPositions, cache, cacheKey },
 * );
 * ```
 *
 * `layout()` runs elkjs in-process by default. Pass a runner to move it off the
 * calling thread: `createNodeRunner()` on Node, `createWebRunner({ createWorker })`
 * in a browser. Measurements and the reasons behind the defaults are in
 * `docs/perf.md`.
 */
export { layout, isLayoutError, resolveEngine, LAYOUT_ENGINE_ENV } from './pipeline.js';

export { buildPlan, compareNodes, groupNodeId, kindRank } from './group.js';
export { buildMemberships, groupKindOf, isMembershipKey, resolveGroupValues } from './group-keys.js';
export type { GroupContext, GroupValue } from './group-keys.js';

export { SUMMARY_THRESHOLD, VISIBLE_NODE_CAP, summarisePlan, summaryNodeId } from './summarise.js';
export type { SummariseOptions } from './summarise.js';

export {
  BASE_ROOT_OPTIONS,
  CONTAINER_PADDING,
  DEFAULT_LEAF_SIZE,
  DEFAULT_SEED,
  PADDING,
  PARTITION_ACTIVATE,
  PARTITION_INDEX,
  SPACING_BY_DEPTH,
  containerOptions,
  interactiveOptions,
  leafOptions,
  rootOptions,
  spacingForDepth,
} from './elk-options.js';
export type { ContainerOptionsInput, HierarchyHandling, LeafOptionsInput, RootOptionsInput } from './elk-options.js';

export { buildElkGraph, partitionedContainersOf, zoneIndexOf } from './elk-graph.js';
export type { ElkGraphBuild, ElkGraphOptions } from './elk-graph.js';

export { chooseStrategy, runPartitionFallback, runPerContainerPasses, runSinglePass } from './passes.js';
export type { PassOptions } from './passes.js';

export { BAND_PADDING, buildScene } from './build-scene.js';
export type { BuildSceneOptions, BuiltScene } from './build-scene.js';

export { EMPTY_GEOMETRY, flattenElk, mergeGeometry, offsetGeometry, toElkTree, toPositionMap } from './geometry.js';
export type { Geometry, Point } from './geometry.js';

export { LAYOUT_CACHE_PREFIX, asLayoutCacheEntry, createMemoryLayoutCache, layoutCacheKey } from './cache.js';
export type { LayoutCache, LayoutCacheEntry, LayoutCacheKeyInput, LayoutCacheValue, MemoryLayoutCache, MemoryLayoutCacheOptions } from './cache.js';

export { PIN_GUTTER, PIN_RETENTION_MS, pin, pinStatuses, prunePins } from './pin.js';
export type { Pin, PinMap, PinOptions, PinStatus, PinStatusMap, PrunePinsOptions } from './pin.js';

export { ELK_URL_GLOBAL, elkUrlOverride, loadElk } from './elk-engine.js';
export type { ElkApi, ElkConstructor } from './elk-engine.js';
export { createInProcessRunner, createNodeRunner } from './runner-node.js';
export type { NodeRunnerOptions } from './runner-node.js';
export { createWebRunner } from './runner-web.js';
export type { WebRunnerOptions } from './runner-web.js';
export { DEFAULT_WORKER_TIMEOUT_MS, createWorkerRunner } from './worker-client.js';
export type { LayoutWorkerReply, LayoutWorkerRequest, WorkerLike } from './worker-client.js';

export { layoutDagre, loadDagre } from './fallback-dagre.js';

export {
  CELL_GAP,
  DEFAULT_ASPECT,
  GRID_ROOT_ID,
  REORDER_THRESHOLD,
  cellSizeOf,
  containerChurn,
  containerHash,
  loadPotpackLeafPacker,
  packGrid,
} from './grid.js';
export type { CellPoint, CellRect, CellSize, GridLayout, GridOptions, GridOrder, LeafPacker, ZoneRect } from './grid.js';

export {
  CORRIDOR_STEP_COST,
  MARGIN_PENALTY,
  MAX_EXPANSIONS,
  OCCUPIED_PENALTY,
  ROUTER_MARGIN,
  TURN_PENALTY,
  routeGrid,
} from './grid-router.js';
export type { GridRoute, GridRouterOptions, GridRouting, GridRoutingStats, RoutableEdge, RoutableGrid } from './grid-router.js';
export {
  CELL_SIZE,
  gridGeometry,
  gridOrderFromCachedPositions,
  gridOrderFromPositions,
  gridOrderFromSerialized,
  serializeGridOrder,
} from './grid-geometry.js';
export type { GridGeometryOptions, GridGeometryResult, SerializedGridOrder } from './grid-geometry.js';

export {
  E_LAYOUT_ENGINE_MISSING,
  E_LAYOUT_FAILED,
  E_LAYOUT_WORKER,
} from './types.js';
export type {
  ElkEdge,
  ElkLayoutOptions,
  ElkNode,
  ElkPoint,
  ElkRunner,
  ElkSection,
  LayoutEngineId,
  LayoutInput,
  LayoutOptions,
  LayoutPlan,
  LayoutPosition,
  LayoutResult,
  LayoutStats,
  LayoutStrategy,
  PartitionFallback,
  PlanEdge,
  PlanNode,
  PositionMap,
} from './types.js';
