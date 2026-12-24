// SPDX-License-Identifier: MIT

/**
 * The layout pipeline, identical in the CLI, a Node worker and a Web Worker:
 *
 * ```
 * view filter -> group-by -> summarisation -> ELK JSON -> pin pass -> SceneGraph
 * ```
 *
 * Determinism comes from the model order and a fixed `elk.randomSeed`; stability
 * across scans comes from `previousPositions`, which seeds ELK's interactive mode
 * so a re-layout moves as little as possible. Hand placement is the one thing the
 * engine is never told about: `options.pins` is honoured after it, by the pass of
 * `pin.ts`, and what that pass did comes back in `stats` - see {@link applyPins}.
 * Nothing in this module mutates its input, and the same input always produces the
 * same scene.
 */
import { CloudmapError, isCloudmapError } from '../errors.js';
import { loadIconProvider } from '../icons/lazy.js';
import type { ProviderId } from '../model/resource.js';
import type { Resource } from '../model/resource.js';
import { bandsWouldLie } from './bands.js';
import { buildScene } from './build-scene.js';
import { asLayoutCacheEntry } from './cache.js';
import type { LayoutCache, LayoutCacheEntry } from './cache.js';
import { layoutDagre } from './fallback-dagre.js';
import type { Geometry } from './geometry.js';
import { flattenElk, toElkTree, toPositionMap } from './geometry.js';
import { gridGeometry, gridOrderFromCachedPositions, gridOrderFromSerialized, serializeGridOrder } from './grid-geometry.js';
import type { SerializedGridOrder } from './grid-geometry.js';
import { buildPlan } from './group.js';
import { partitionedContainersOf } from './elk-graph.js';
import { bandableContainers, packedContainers } from './pack.js';
import { chooseStrategy, runPartitionFallback, runPerContainerPasses, runSinglePass } from './passes.js';
import { pin, pinStatuses } from './pin.js';
import type { PinMap, PinStatus, PinStatusMap } from './pin.js';
import { createInProcessRunner } from './runner-node.js';
import { SUMMARY_THRESHOLD, VISIBLE_NODE_CAP, summarisePlan } from './summarise.js';
import { E_LAYOUT_FAILED } from './types.js';
import type { ElkRunner, LayoutEngineId, LayoutInput, LayoutOptions, LayoutPlan, LayoutResult, PositionMap } from './types.js';

/** How many pins this run ended up in one state. */
const countPins = (statuses: PinStatusMap, status: PinStatus): number => Object.values(statuses).filter((value) => value === status).length;

/**
 * The post-layout pin pass, run on the geometry ELK produced and never on its input.
 *
 * This is the seam ADR-18 asks for: the engine lays the graph out knowing nothing of
 * the hand placements, and only then does `pin.ts` move the pinned nodes back, grow
 * what has to contain them, push the unpinned out of the way and re-route what moved.
 * The pass speaks the tree ELK hands back, so the flattened geometry is rebuilt into
 * one for its duration ({@link toElkTree}) and flattened straight back.
 *
 * Nothing to honour is nothing done: with no pin at all the run's own geometry comes
 * back by reference, and so it does when every pin is stale or absent - `pin` answers
 * with its input in that case. A layout the pass cannot change is therefore identical,
 * object for object, to the same layout before pins existed.
 */
const applyPins = (plan: LayoutPlan, geometry: Geometry, pins: PinMap, viewId: string): { readonly geometry: Geometry; readonly statuses: PinStatusMap } => {
  if (Object.keys(pins).length === 0) return { geometry, statuses: {} };
  const tree = toElkTree(plan, geometry);
  const placed = pin(tree, pins, { viewId });
  return { geometry: placed === tree ? geometry : flattenElk(placed), statuses: pinStatuses(tree, pins, { viewId }) };
};

/** Environment variable that swaps the engine without a code change. */
export const LAYOUT_ENGINE_ENV = 'CLOUDMAP_LAYOUT_ENGINE';

const engineFromEnv = (): LayoutEngineId | undefined => {
  const raw = typeof process === 'undefined' ? undefined : process.env?.[LAYOUT_ENGINE_ENV];
  return raw === 'dagre' || raw === 'elk' ? raw : undefined;
};

/** The engine that will be used: explicit option, then the environment, then elkjs. */
export const resolveEngine = (options: LayoutOptions = {}): LayoutEngineId => options.engine ?? engineFromEnv() ?? 'elk';

const readCache = async (cache: LayoutCache | undefined, key: string | undefined): Promise<LayoutCacheEntry | undefined> =>
  cache === undefined || key === undefined ? undefined : asLayoutCacheEntry((await cache.get(key)) ?? undefined);

/**
 * The two readings of "this container is partitioned", which are not the same
 * list and must not be confused.
 *
 * `declared` is every container whose children carry more than one zone. It is
 * what `buildScene` bands, because a band is a fact about the geometry that came
 * back and `honestBands` is what checks it.
 *
 * `enforced` is the subset ELK should really run its partition machinery over -
 * `declared` minus whatever `pack.ts` sends to `rectpacking`, which ignores
 * `partitioning.activate` outright. A packed container cannot be asked whether
 * its bands "would lie", and laying it out again through `runPartitionFallback`
 * only puts it back in the `layered` column that packing existed to remove.
 */
interface Partitions {
  readonly declared: readonly string[];
  readonly enforced: readonly string[];
}

/** Runs the ELK strategy the options ask for, retrying without partitions if ELK rejects them. */
const runElk = async (
  runner: ElkRunner,
  plan: LayoutPlan,
  strategy: 'single' | 'per-container',
  partitions: Partitions,
  options: LayoutOptions,
): Promise<{ readonly geometry: Geometry; readonly usedPartitionFallback: boolean }> => {
  const partitioned = partitions.enforced;
  const passOptions = {
    ...(options.seed === undefined ? {} : { seed: options.seed }),
    ...(options.leafSize === undefined ? {} : { leafSize: options.leafSize }),
    ...(options.strongInteractive === undefined ? {} : { strongInteractive: options.strongInteractive }),
  };
  const previousPositions = options.previousPositions;
  const withPrevious = previousPositions === undefined ? passOptions : { ...passOptions, previousPositions };
  const fallback = options.partitionFallback ?? 'auto';

  const native = async (): Promise<Geometry> =>
    strategy === 'single' ? runSinglePass(runner, plan, withPrevious) : runPerContainerPasses(runner, plan, withPrevious);

  // `always` is the explicit override - "lay every partitioned container out on
  // its own graph, whatever it costs" - so it takes `declared`, packed containers
  // included. Only the automatic path below has to weigh what the fallback costs.
  if (fallback === 'always' && partitions.declared.length > 0) {
    return {
      geometry: await runPartitionFallback(runner, plan, partitions.declared, withPrevious),
      usedPartitionFallback: true,
    };
  }
  const attempt = async (): Promise<Geometry | undefined> => {
    try {
      return await native();
    } catch (cause) {
      // elkjs #183: partitioning can throw on a partition-crossing cycle inside
      // INCLUDE_CHILDREN. The documented answer is a per-container pass.
      if (fallback === 'never' || partitioned.length === 0) {
        throw new CloudmapError(E_LAYOUT_FAILED, `The layout engine rejected the graph: ${String(cause)}`, { cause });
      }
      return undefined;
    }
  };

  const geometry = await attempt();
  // The gate of `05-TECH-DOC.md` §5.2 item 4: pass = every zone forms one
  // contiguous band. elkjs reads `partitioning.activate` only on the graph it
  // lays out, so a nested container's partitions can come out interleaved
  // without ELK complaining - and then the bands would lie. When they would (or
  // when ELK threw), the documented fallback stops being opt-in for this run.
  const accepted =
    geometry !== undefined &&
    (fallback === 'never' || partitioned.length === 0 || !bandsWouldLie(plan.nodes, geometry.rects, partitioned));
  if (accepted && geometry !== undefined) return { geometry, usedPartitionFallback: false };
  return { geometry: await runPartitionFallback(runner, plan, partitioned, withPrevious), usedPartitionFallback: true };
};

/** An isometric run and the packing it should be remembered by. */
interface GridRun {
  readonly geometry: Geometry;
  readonly grid: SerializedGridOrder;
}

/**
 * The isometric run: pack, route, scale.
 *
 * SEEDING PREFERS THE STORED PACKING. `packGrid` keeps a survivor in its slot by
 * replaying the previous run's child ORDER, and an order is not a function of the
 * boxes it produced - so when the cache carried one (`seeded.grid`) it is used
 * verbatim and an unchanged estate comes back byte-identical. A host that stored
 * positions alone falls back to reading an order out of them, and that reading is
 * accepted only when a trial pack proves it draws the cached cells - see
 * {@link gridOrderFromCachedPositions}. An unproven order is worse than none.
 */
const gridRun = (plan: LayoutPlan, seeded: LayoutCacheEntry | undefined): GridRun => {
  const previous =
    seeded === undefined
      ? undefined
      : seeded.grid !== undefined
        ? gridOrderFromSerialized(seeded.grid)
        : gridOrderFromCachedPositions(seeded.positions, plan);
  const packed = gridGeometry(plan, previous === undefined ? {} : { previous });
  return { geometry: packed.geometry, grid: serializeGridOrder(packed.grid) };
};

/** The distinct providers an estate is made of — the key the type tables are loaded by. */
const providersOf = (resources: readonly Resource[]): ReadonlySet<ProviderId> => new Set(resources.map((resource) => resource.provider));

/**
 * Lays a resource set out and returns a drawable scene, the parent-relative
 * positions to feed back next time, and what the run did.
 *
 * @param input resources, their relationships and an optional view
 * @param options engine, strategy, seed, seeding positions, cache — every field optional
 */
export const layout = async (input: LayoutInput, options: LayoutOptions = {}): Promise<LayoutResult> => {
  const engine = resolveEngine(options);
  const cap = options.visibleNodeCap ?? VISIBLE_NODE_CAP;
  // THE ONE AWAIT THAT MAKES THE LAZY REGISTRY SAFE. `buildPlan` freezes an icon ref
  // onto every node and `renderSvg` only ever reads those refs back, so a provider's
  // type table has to be in hand HERE or its rows are lost for the life of the scene.
  // Keyed by the providers the estate actually contains: an AWS-only map awaits a
  // resolved promise and loads nothing.
  const icons = options.icons ?? (await loadIconProvider(providersOf(input.resources)));
  const plan = summarisePlan(buildPlan(input, { icons }), {
    threshold: options.summaryThreshold ?? SUMMARY_THRESHOLD,
    cap,
  });
  const declaredPartitions = partitionedContainersOf(plan.nodes);
  const partitions: Partitions = {
    declared: declaredPartitions,
    enforced: bandableContainers(
      declaredPartitions,
      packedContainers(plan, {
        partitioned: new Set(declaredPartitions),
        ...(options.leafSize === undefined ? {} : { leafSize: options.leafSize }),
      }),
    ),
  };
  // An explicit `previousPositions` outranks the cache and brings its own
  // `previousGrid` with it; otherwise a cache hit supplies both halves at once.
  const seeded: LayoutCacheEntry | undefined =
    options.previousPositions === undefined
      ? await readCache(options.cache, options.cacheKey)
      : {
          positions: options.previousPositions,
          ...(options.previousGrid === undefined ? {} : { grid: options.previousGrid }),
        };
  const withSeed: LayoutOptions = seeded === undefined ? options : { ...options, previousPositions: seeded.positions };

  const strategy = engine === 'dagre' ? 'per-container' : chooseStrategy(plan.nodes.length, options.strategy ?? 'auto', cap);
  const runner = options.runner ?? createInProcessRunner();

  // THE ISOMETRIC PATH DOES NOT GO THROUGH AN ENGINE. ELK returns continuous
  // coordinates and diagonal edge sections; projected isometrically they read as a
  // starburst of connectors over the drawing. `grid-geometry.ts` packs the same plan
  // onto a cell lattice and routes the edges orthogonally through the free cells,
  // which is what makes the iso view a floor plan with corridors. `buildScene` needs
  // no change either way - it already prefers `Geometry.routes`.
  const iso = options.projection === 'iso' ? gridRun(plan, seeded) : undefined;
  const run =
    iso !== undefined
      ? { geometry: iso.geometry, usedPartitionFallback: false }
      : engine === 'dagre'
        ? { geometry: await layoutDagre(plan, withSeed), usedPartitionFallback: false }
        : await runElk(runner, plan, strategy, partitions, withSeed);

  // A pin is valid for one view, and the view a run draws is the one it was given -
  // its name is the identity every other keyed thing here uses, `layoutCacheKey`
  // included. No view means the empty name, which is what `pin.ts` defaults to.
  const pinned = applyPins(plan, run.geometry, options.pins ?? {}, input.view?.name ?? '');

  const built = buildScene(plan, pinned.geometry, {
    ...(options.projection === undefined ? {} : { projection: options.projection }),
    partitionedContainers: partitions.declared,
  });
  // THE ENGINE'S POSITIONS, NOT THE PINNED ONES. These are what a host feeds back as
  // `previousPositions` and what the cache stores under a key that knows nothing of
  // pins; writing the drag in here would seed ELK with it next run - the one thing
  // `pin.ts` forbids - and would hand this user's hand placement to everyone else
  // sharing the entry. The pins are re-applied on top of the hit instead, every run.
  const positions = toPositionMap(
    run.geometry.rects,
    new Map(plan.nodes.map((n) => [n.id, n.parentId])),
  );
  // THE PACKING TRAVELS WITH THE POSITIONS. Without it the next run can only
  // guess the order these boxes were laid out in, and a wrong guess re-flows
  // containers that did not change - the bug this third argument exists to end.
  if (options.cache !== undefined && options.cacheKey !== undefined) {
    await options.cache.set(options.cacheKey, positions, iso?.grid);
  }

  return {
    scene: built.scene,
    positions,
    // Only the isometric path has an order to remember; the 2D path is ELK's.
    ...(iso === undefined ? {} : { gridOrder: iso.grid }),
    stats: {
      engine,
      strategy,
      visibleNodes: built.scene.nodes.length,
      hiddenNodes: plan.hiddenNodes,
      summaryNodes: plan.summaryNodes,
      partitionedContainers: partitions.declared.length,
      usedPartitionFallback: run.usedPartitionFallback,
      straightEdges: built.straightEdges,
      appliedPins: countPins(pinned.statuses, 'applied'),
      stalePins: countPins(pinned.statuses, 'stale'),
      absentPins: countPins(pinned.statuses, 'absent'),
    },
  };
};

/** `true` when the error came from the layout engine rather than from the caller's data. */
export const isLayoutError = (error: unknown): boolean => isCloudmapError(error) && error.code.startsWith('E_LAYOUT_');
