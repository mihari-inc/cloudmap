// SPDX-License-Identifier: MIT

/**
 * Shared types of the layout pipeline: the ELK JSON subset the engine speaks,
 * the runner contract, the intermediate plan produced by grouping and
 * summarisation, and the public options/result shapes.
 *
 * Everything here is data only — no behaviour, so any module of the pipeline can
 * import it without a cycle.
 */
import type { IconProvider } from '../icons/provider.js';
import type { Kind } from '../model/kinds.js';
import type { Confidence, RelType, Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import type { Badge, NodeStatus, Projection, View } from '../model/view.js';
import type { IconRef, NodeOrigin, SceneGraph } from '../render/scene.js';
import type { LayoutCache } from './cache.js';
import type { SerializedGridOrder } from './grid-geometry.js';
import type { PinMap } from './pin.js';

/** Error code: the selected layout engine is not installed. */
export const E_LAYOUT_ENGINE_MISSING = 'E_LAYOUT_ENGINE_MISSING';
/** Error code: the engine rejected the graph (bad options, partitioning, …). */
export const E_LAYOUT_FAILED = 'E_LAYOUT_FAILED';
/** Error code: a layout worker died or answered with an error. */
export const E_LAYOUT_WORKER = 'E_LAYOUT_WORKER';

/** A node box. Positions are **parent-relative**, exactly as ELK reads and writes them. */
export interface LayoutPosition {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** `id → parent-relative box`. A plain record so it survives `structuredClone` and JSON. */
export type PositionMap = Readonly<Record<string, LayoutPosition>>;

/** Which engine lays the graph out. `dagre` is the zero-EPL fallback. */
export type LayoutEngineId = 'elk' | 'dagre';

/** How the graph is fed to the engine. `auto` picks from the visible-node count. */
export type LayoutStrategy = 'auto' | 'single' | 'per-container';

/** When to use the per-container partition fallback of `docs/perf.md`. */
export type PartitionFallback = 'auto' | 'always' | 'never';

/** ELK layout options are always strings on the wire. */
export type ElkLayoutOptions = Readonly<Record<string, string>>;

/** A point of an ELK edge section. */
export interface ElkPoint {
  readonly x: number;
  readonly y: number;
}

/** One routed section of an ELK edge. */
export interface ElkSection {
  readonly startPoint: ElkPoint;
  readonly endPoint: ElkPoint;
  readonly bendPoints?: readonly ElkPoint[];
}

/** An ELK edge, declared on the lowest common ancestor of its endpoints. */
export interface ElkEdge {
  readonly id: string;
  readonly sources: readonly string[];
  readonly targets: readonly string[];
  readonly layoutOptions?: ElkLayoutOptions;
  readonly sections?: readonly ElkSection[];
}

/** An ELK node; `x`/`y` are filled in by the engine and are parent-relative. */
export interface ElkNode {
  readonly id: string;
  readonly layoutOptions?: ElkLayoutOptions;
  readonly width?: number;
  readonly height?: number;
  readonly x?: number;
  readonly y?: number;
  readonly children?: readonly ElkNode[];
  readonly edges?: readonly ElkEdge[];
}

/**
 * What a runner does: lay one ELK graph out and give it back. Implementations
 * run elkjs in-process, on `worker_threads` or in a Web Worker.
 */
export interface ElkRunner {
  run(graph: ElkNode): Promise<ElkNode>;
  /** Releases the underlying worker, if any. Safe to call twice. */
  dispose?(): void | Promise<void>;
}

/** A node of the intermediate plan — one box the engine will place. */
export interface PlanNode {
  readonly id: string;
  readonly kind: Kind;
  readonly label: string;
  readonly parentId: string | null;
  readonly icon: IconRef;
  readonly badges: readonly Badge[];
  /** Availability zone, when the node carries one; drives the ELK partitions. */
  readonly zone?: string;
  readonly status?: NodeStatus;
  readonly summary?: { readonly of: Kind; readonly count: number };
  /** Resource id when this node is one of several drawings of the same resource. */
  readonly instanceOf?: string;
  /** `true` for a group container that has no resource behind it. */
  readonly virtual: boolean;
  /**
   * `'drawn'` when a human asserted this node, absent for everything else.
   *
   * Derived in `group.ts` from `provenance.source === 'manual'` and nowhere else -
   * the same enum value `../protocol/ingest-guard.ts` refuses on the wire. It is
   * carried here so `build-scene.ts` can put it on `SceneNode.origin`, which
   * is the only thing the renderers branch on.
   */
  readonly origin?: NodeOrigin;
}

/** An edge of the intermediate plan. */
export interface PlanEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: RelType;
  readonly confidence: Confidence;
}

/** What grouping and summarisation hand to the ELK graph builder. */
export interface LayoutPlan {
  readonly nodes: readonly PlanNode[];
  readonly edges: readonly PlanEdge[];
  /** Resources dropped by the filter, the summariser or the visible-node cap. */
  readonly hiddenNodes: number;
  readonly summaryNodes: number;
}

/** What the pipeline lays out: a resource set, its edges and an optional view. */
export interface LayoutInput {
  readonly resources: readonly Resource[];
  readonly relationships?: readonly Relationship[];
  readonly view?: View;
}

/** Everything the pipeline lets a caller decide. All fields are optional. */
export interface LayoutOptions {
  readonly engine?: LayoutEngineId;
  readonly strategy?: LayoutStrategy;
  readonly projection?: Projection;
  /** ELK's `randomSeed`; the same seed on the same input always gives the same scene. */
  readonly seed?: number;
  /** Parent-relative boxes of the previous layout; enables `elk.interactive`. */
  readonly previousPositions?: PositionMap;
  /**
   * The previous isometric packing, as returned in {@link LayoutResult.gridOrder}.
   * Read only next to `previousPositions` — a cache hit carries both itself. It
   * is what makes an unchanged estate come back identical instead of re-flowed.
   */
  readonly previousGrid?: SerializedGridOrder;
  /**
   * Opt-in: let `previousPositions` drive ELK's layering and node placement, so a
   * host's hand-placed nodes survive. Off by default because it drifts - see
   * `docs/perf.md`.
   */
  readonly strongInteractive?: boolean;
  /** More than this many leaves of one kind in one container collapse (default 40). */
  readonly summaryThreshold?: number;
  /** Hard ceiling on drawn nodes (default 1500, the measured figure of `docs/perf.md`). */
  readonly visibleNodeCap?: number;
  readonly partitionFallback?: PartitionFallback;
  /** Runs ELK; defaults to an in-process runner. */
  readonly runner?: ElkRunner;
  readonly cache?: LayoutCache;
  /** Overrides the computed cache key. */
  readonly cacheKey?: string;
  readonly leafSize?: { readonly width: number; readonly height: number };
  /**
   * Hand placements to honour, `node id -> pin`. Applied AFTER the engine by the
   * post-layout pass of `pin.ts`, never fed to ELK: a pin changes no ELK input, so
   * it changes no `layoutCacheKey` either and an estate hits the same cached
   * layout whether the host holds pins or not (ADR-18). What the pass did with
   * each of them comes back in {@link LayoutStats}.
   */
  readonly pins?: PinMap;
  /**
   * The icon chain the plan's refs come from.
   *
   * Absent, `layout()` builds one over the type tables of the providers the estate
   * actually contains, loading the on-demand ones first (`../registry/lazy.ts`). Pass
   * one to register Tier-2 vendor artwork, or to pin the resolution to a registry the
   * host composed itself.
   */
  readonly icons?: IconProvider;
}

/** What the pipeline did, for logs, tests and perf tracking. */
export interface LayoutStats {
  readonly engine: LayoutEngineId;
  readonly strategy: 'single' | 'per-container';
  readonly visibleNodes: number;
  readonly hiddenNodes: number;
  readonly summaryNodes: number;
  readonly partitionedContainers: number;
  readonly usedPartitionFallback: boolean;
  /** Edges emitted as two-point connectors because no routing was available. */
  readonly straightEdges: number;
  /** Pins honoured: the node was in this run, in that view, under the parent it was dropped in. */
  readonly appliedPins: number;
  /**
   * Pins the run could not honour because the node moved out from under them - another
   * view, or a new parent. A stale pin is a recorded state, never a silent no-op: the
   * user placed that node by hand and is owed the news that the placement did not apply.
   */
  readonly stalePins: number;
  /** Pins naming a node absent from this run; kept, because the node may come back (see `pin.ts`). */
  readonly absentPins: number;
}

/** The pipeline's answer: a drawable scene plus what to feed back as `previousPositions`. */
export interface LayoutResult {
  readonly scene: SceneGraph;
  readonly positions: PositionMap;
  /**
   * The isometric packing, absent on the 2D path. A host that persists layouts
   * itself instead of implementing {@link LayoutCache} must store this beside
   * `positions` and hand it back as {@link LayoutOptions.previousGrid}, or the
   * next isometric scan can only guess the order and will re-flow the map.
   */
  readonly gridOrder?: SerializedGridOrder;
  readonly stats: LayoutStats;
}
