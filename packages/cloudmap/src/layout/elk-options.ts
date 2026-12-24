// SPDX-License-Identifier: MIT

/**
 * The ELK option sets, in one place. Every value is a string because that is what
 * ELK reads, and every set is built by a pure function so the same arguments
 * always give the same options object.
 *
 * The choices are the ones measured in `docs/perf.md` and specified by the layout
 * design: `layered` + `INCLUDE_CHILDREN` + `ORTHOGONAL`, a fixed random seed,
 * `BRANDES_KOEPF` node placement (never `NETWORK_SIMPLEX`, which is ~10× slower
 * with partitioning active), and `elk.interactive` **only** when previous
 * positions are supplied.
 */
import type { ElkLayoutOptions, PositionMap } from './types.js';

/** Activates ELK partitioning on a container; availability-zone bands are partitions. */
export const PARTITION_ACTIVATE = 'org.eclipse.elk.partitioning.activate';

/** The partition index of one child; zones sorted by name, index 0 leftmost. */
export const PARTITION_INDEX = 'org.eclipse.elk.partitioning.partition';

/** Default `elk.randomSeed`. */
export const DEFAULT_SEED = 1;

/** Node spacing per containment depth (0 = outermost). Deeper levels sit tighter. */
export const SPACING_BY_DEPTH: readonly number[] = Object.freeze([48, 40, 32, 24]);

/** Gap `layered` leaves between two layers, in layout units; the estimator reads it too. */
export const SPACING_BETWEEN_LAYERS = 40;

/** Container padding in layout units; the extra top leaves room for the title band. */
export const PADDING = Object.freeze({ top: 28, left: 16, bottom: 16, right: 16 });

/** The same padding in ELK's own notation. */
export const CONTAINER_PADDING = `[top=${PADDING.top},left=${PADDING.left},bottom=${PADDING.bottom},right=${PADDING.right}]`;

/** Default size of a leaf box, in layout units. */
export const DEFAULT_LEAF_SIZE = Object.freeze({ width: 120, height: 64 });

/** Spacing for a container at `depth` (the last entry repeats for deeper levels). */
export const spacingForDepth = (depth: number): number =>
  SPACING_BY_DEPTH[Math.min(Math.max(depth, 0), SPACING_BY_DEPTH.length - 1)] ?? 24;

/** Options shared by every root graph, whatever the hierarchy mode. */
export const BASE_ROOT_OPTIONS: ElkLayoutOptions = Object.freeze({
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.aspectRatio': '1.6',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.spacing.nodeNodeBetweenLayers': String(SPACING_BETWEEN_LAYERS),
});

/** How children of a graph are laid out relative to their parent. */
export type HierarchyHandling = 'INCLUDE_CHILDREN' | 'SEPARATE_CHILDREN';

/** Arguments of {@link rootOptions}. */
export interface RootOptionsInput {
  readonly hierarchy?: HierarchyHandling;
  readonly seed?: number;
  readonly depth?: number;
  /** When present (and non-empty) ELK is put in interactive mode. */
  readonly previousPositions?: PositionMap;
  /** `true` when the graph carries ELK partitions; keeps layering out of interactive mode. */
  readonly partitioned?: boolean;
  /** Opt-in: let the seeded coordinates drive layering and placement. */
  readonly strongInteractive?: boolean;
}

/**
 * Options of a seeded run.
 *
 * Measured, not assumed (`docs/perf.md`): in elkjs 0.12 `elk.interactive` plus
 * `semiInteractive` does **not** change the result - the layout of a seeded run is
 * identical to a fresh one, and stability comes from the model order alone. Only
 * the full interactive set (cycle breaking, layering, crossing minimisation and
 * node placement) actually reads the seeded `x`/`y`, and it drifts: re-laying an
 * unchanged graph out under it moves nodes and does not converge. So the strong
 * set is opt-in (`strong: true`) for hosts that want hand-placement respected,
 * never the default. `layering` is left out when partitions are active, because
 * partitions assign the layers themselves.
 */
export const interactiveOptions = (partitioned: boolean, strong = false): ElkLayoutOptions =>
  Object.freeze({
    'elk.interactive': 'true',
    'elk.layered.crossingMinimization.semiInteractive': 'true',
    ...(strong
      ? {
          'elk.layered.crossingMinimization.strategy': 'INTERACTIVE',
          'elk.layered.cycleBreaking.strategy': 'INTERACTIVE',
          'elk.layered.nodePlacement.strategy': 'INTERACTIVE',
          ...(partitioned ? {} : { 'elk.layered.layering.strategy': 'INTERACTIVE' }),
        }
      : {}),
  });

/**
 * Options of the graph handed to `elk.layout()`. The interactive set appears only
 * when previous positions seed the run, so a fresh layout is never asked to
 * preserve coordinates it does not have.
 */
export const rootOptions = (input: RootOptionsInput = {}): ElkLayoutOptions => {
  const seeded = Object.keys(input.previousPositions ?? {}).length > 0;
  return Object.freeze({
    ...BASE_ROOT_OPTIONS,
    'elk.hierarchyHandling': input.hierarchy ?? 'INCLUDE_CHILDREN',
    'elk.randomSeed': String(input.seed ?? DEFAULT_SEED),
    'elk.spacing.nodeNode': String(spacingForDepth(input.depth ?? 0)),
    'elk.padding': CONTAINER_PADDING,
    ...(seeded ? interactiveOptions(input.partitioned === true, input.strongInteractive === true) : {}),
  });
};

/** Arguments of {@link containerOptions}. */
export interface ContainerOptionsInput {
  readonly depth: number;
  /**
   * `true` when the run is seeded. Under `INCLUDE_CHILDREN` ELK refuses a graph
   * whose root and children disagree on the hierarchy-aware processor, so the
   * interactive strategies must be repeated on every container.
   */
  readonly interactive?: boolean;
  /** `true` when the graph carries partitions (keeps layering out of interactive mode). */
  readonly partitioned?: boolean;
  /** Opt-in: let the seeded coordinates drive layering and placement. */
  readonly strongInteractive?: boolean;
  /** `true` when this container's children carry availability zones. */
  readonly partition?: boolean;
  /**
   * `true` when the container holds several children that no edge connects. ELK
   * layered puts unconnected nodes in one layer, so such a container came out one
   * tile wide and n tiles tall - 60 leaves in a 152 x 5300 box, 34.9:1.
   */
  readonly pack?: boolean;
  /** The container's own partition index, when its parent partitions. */
  readonly partitionIndex?: number;
  readonly position?: { readonly x: number; readonly y: number };
}

/**
 * Options that lay a container's children out as a near-square grid instead of
 * one layer. `layered.wrapping` is not the answer: measured on elkjs 0.12 it
 * leaves an edge-less container exactly as tall as before (`aspectRatio` alone is
 * read only by algorithms that can wrap), while `rectpacking` - which exists for
 * unconnected boxes - is honoured even on a nested node inside an
 * `INCLUDE_CHILDREN` pass and is faster than layered for that shape.
 */
export const PACK_OPTIONS: ElkLayoutOptions = Object.freeze({
  'elk.algorithm': 'rectpacking',
  'elk.aspectRatio': '1.6',
});

/** Options of one container node. Containers size themselves from their children. */
export const containerOptions = (input: ContainerOptionsInput): ElkLayoutOptions =>
  Object.freeze({
    'elk.padding': CONTAINER_PADDING,
    ...(input.pack === true ? PACK_OPTIONS : {}),
    ...(input.interactive === true ? interactiveOptions(input.partitioned === true, input.strongInteractive === true) : {}),
    'elk.spacing.nodeNode': String(spacingForDepth(input.depth)),
    ...(input.partition === true ? { [PARTITION_ACTIVATE]: 'true' } : {}),
    ...(input.partitionIndex === undefined ? {} : { [PARTITION_INDEX]: String(input.partitionIndex) }),
    ...(input.position === undefined ? {} : { 'elk.position': `(${input.position.x},${input.position.y})` }),
  });

/** Arguments of {@link leafOptions}. */
export interface LeafOptionsInput {
  readonly partitionIndex?: number;
  readonly position?: { readonly x: number; readonly y: number };
}

/**
 * Options of one leaf node. No `nodeSize.constraints` on purpose: the scene sizes
 * its own boxes and passes `width`/`height`, and `NODE_LABELS` would ask ELK to
 * derive the size from ELK labels this package never emits - collapsing every leaf
 * to 0 x 0.
 */
export const leafOptions = (input: LeafOptionsInput = {}): ElkLayoutOptions =>
  Object.freeze({
    ...(input.partitionIndex === undefined ? {} : { [PARTITION_INDEX]: String(input.partitionIndex) }),
    ...(input.position === undefined ? {} : { 'elk.position': `(${input.position.x},${input.position.y})` }),
  });
