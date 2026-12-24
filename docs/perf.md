# Performance

Two budgets are measured here: **layout time** (this page's first half) and **bundle
size** (the [Bundle](#bundle) section, which the `size-limit` gate enforces).

Layout is the only expensive step of the pipeline, and until it was measured the
2 s / 3 s budgets in the design notes were guesses: nobody publishes elkjs timings
at 2k or 10k nodes, and elkjs is a ~1.5 MB GWT build. This page records the
measurement, the default it decided, and how to reproduce it.

Reproduce with `node scripts/bench-layout.mjs` (every measurement runs in its own
child process under a hard timeout, so `maxRSS` is per-measurement and a hang is a
recorded result rather than a stuck run):

```
node scripts/bench-layout.mjs                                  # all seven measurements
node scripts/bench-layout.mjs --measure a fixtures/perf/synthetic-2k.json
```

## Machine

| | |
|---|---|
| Node | v24.11.1 |
| Platform | darwin / arm64 (Apple silicon laptop, on battery-neutral load) |
| elkjs | 0.12.0, `lib/elk.bundled.js`, in-process (no worker) |
| Date | 2026-09-08 |

`elk.bundled.js` is 1 572 KB on disk; importing it costs ~69 ms and constructing
one `ELK` instance ~27 ms. That fixed cost is **excluded** from the timings below
(the clock starts after the import) because a runner imports elkjs once and lays
out many graphs; it is what a cold Web Worker pays before its first layout.

## Measurements

Variant **(a)** is one `elk.layout()` over the whole containment tree with
`elk.hierarchyHandling=INCLUDE_CHILDREN`. Variant **(b)** is one
`SEPARATE_CHILDREN` pass per container, bottom-up, each laid-out container reused
as a fixed-size node by its parent, plus a final root pass — the cross-container
edges are *not* routed in (b), which is exactly why it is cheaper and why its
quality is lower.

| Variant | Fixture | Visible nodes | Wall time | Peak RSS | Heap after |
|---|---|---:|---:|---:|---:|
| (a) `INCLUDE_CHILDREN` | `fixtures/layout/vpc-2az-cross-az-cycle.json` | 11 | 90 ms | 119 MB | 20 MB |
| (b) `SEPARATE_CHILDREN` | `fixtures/layout/vpc-2az-cross-az-cycle.json` | 11 | 82 ms | 115 MB | 22 MB |
| (a) `INCLUDE_CHILDREN` | `fixtures/perf/synthetic-2k.json` | 1 987 | **1 013 ms** | 319 MB | 108 MB |
| (b) `SEPARATE_CHILDREN` | `fixtures/perf/synthetic-2k.json` | 1 987 | 570 ms | 215 MB | 48 MB |
| (a) `INCLUDE_CHILDREN` | `fixtures/perf/synthetic-5k.json` | 4 924 | **2 044 ms** | 411 MB | 170 MB |
| (b) `SEPARATE_CHILDREN` | `fixtures/perf/synthetic-5k.json` | 4 924 | 1 093 ms | 223 MB | 50 MB |

Both fixtures are four levels deep (account > region > VPC > subnet > leaves) over
2 and 3 regions, 2 availability zones each. Scaling from 2k to 5k is close to
linear in both variants (2.0× time for 2.5× nodes), so the layered algorithm is not
the super-linear risk the budget feared at this size; peak RSS grows sub-linearly.

### The whole pipeline, not just the ELK pass

The table above times one `elk.layout()` call over every resource. What a caller
actually runs is `layout()`, which filters, groups, summarises and *then* lays out,
so it never hands ELK more than the cap:

| Fixture | Resources | Visible after summarisation | Summary nodes | Whole pipeline |
|---|---:|---:|---:|---:|
| `synthetic-2k.json` | 1 987 | 1 494 | 17 | **0.8 - 1.1 s** |
| `synthetic-5k.json` | 4 924 | 1 497 | 137 | **1.4 s** |

Both keep every cross-container edge routed (`stats.straightEdges === 0`) and use
the single `INCLUDE_CHILDREN` pass. The 5k estate is not meaningfully slower
because the cap, not the estate, decides how much geometry ELK sees - which is the
whole point of summarising before laying out.

## Chosen default

**A single `INCLUDE_CHILDREN` pass is the default.** It lays out the 2k fixture in
1.0 s — a third of the 3 s budget — and still finishes the 5k fixture in 2.0 s, so
the pass that routes cross-container edges properly is affordable at every size the
engine is allowed to draw.

The consequences, restated with the measured numbers:

- **Visible-node cap: 1 500.** `summarise.ts` collapses >40 leaves of one kind per
  container and then enforces a global cap of 1 500 visible nodes. At 1 987 nodes
  variant (a) costs 1.0 s, so the cap keeps a default view comfortably under a
  second; the cap exists for readability as much as for time.
- **Escalation threshold: 1 500 visible nodes.** Above the cap — a host that raises
  it deliberately, or an expand-on-click subtree that grows past it — `passes.ts`
  switches to the per-container `SEPARATE_CHILDREN` strategy, which is ~1.8× faster
  and needs ~half the peak RSS, and uses one `INCLUDE_CHILDREN` pass only for the
  cross-container edges. `LayoutOptions.strategy` (`'auto' | 'single' | 'per-container'`)
  overrides the automatic choice.
- **Client-side re-layout stays the default** for Group By and filter changes: a
  1 s worker round-trip is acceptable interactively, and re-layouts are seeded with
  `previousPositions`, which only makes them cheaper.
- **Expand-on-click re-lays out one container**, never the whole graph — a container
  of a few dozen children is a sub-10 ms pass.

## Partitioning gate (elkjs #183)

`SceneGraph.bands[]` — the availability-zone bands drawn under a VPC's children —
are ELK partitions, the only mechanism that produces contiguous bands (without
partition awareness the layer sweep interleaves subnets of different zones). The
open risk was elkjs issue #183: `partitioning.activate` throwing
`NoSuchElementException` when a partition-crossing cycle exists inside an
`INCLUDE_CHILDREN` hierarchy — and cross-AZ cycles are normal here.

`fixtures/layout/vpc-2az-cross-az-cycle.json` is that worst case: one account >
region > VPC with two zones, an ALB in `eu-west-1a` routing to instances in both
zones, `secured_by` / `peers_with` edges pointing back so a partition-crossing cycle
exists, and the account, region and the security group deliberately carrying **no**
partition.

| Measurement | Result |
|---|---|
| (c) `INCLUDE_CHILDREN` + `partitioning.activate` on the VPC node only | **passes** — 93 ms, peak RSS 126 MB; layout completes, no exception |
| Zone bands | **one contiguous span per zone**: `eu-west-1a` x ∈ [31, 333], `eu-west-1b` x ∈ [383, 535] inside the VPC — disjoint, so each zone is a single band |

That fixture passes natively, but it does **not** generalise, and the earlier
wording of this section ("one contiguous span per zone") was read as if it did.
Measured on elkjs 0.12: `partitioning.activate` is honoured only on the graph the
layered algorithm is actually run on. Under one `INCLUDE_CHILDREN` pass that graph
is the root, so the option set on a nested VPC node is ignored, and the zones come
out contiguous only when the edges happen to separate them - which is what makes
the cycle fixture pass. `fixtures/tfstate/vpc-2az-6subnets.json`, six subnets in
two zones with no edge at all, is the counter-example: the six landed in one
interleaved layer, and the two bands overlapped by 144 x 210 units, each enclosing
subnets of the other zone.

Two probes on the same six-node partition set, for the record:

| Graph handed to `elk.layout()` | Result |
|---|---|
| root > VPC node carrying `partitioning.activate`, `INCLUDE_CHILDREN` | interleaved, one layer — the option is ignored |
| root graph `SEPARATE_CHILDREN`, same VPC node | interleaved as well, plus the partition constraint is dropped |
| the VPC **is** the graph (`buildElkGraph({ rootId })`), `INCLUDE_CHILDREN` | correctly partitioned: zone a at x 16, zone b at x 176 |

So the bands are verified rather than trusted:

1. The native pass runs first. `bandsWouldLie()` (`src/layout/bands.ts`) then checks
   the bands it would produce: two bands of one container may not share area, and
   no band may cover a child of another zone.
2. When they would lie, the pipeline re-runs through the documented fallback,
   which lays **each partitioned container out as its own ELK graph** - the only
   placement elkjs reads the option from - over the tree edges plus one direction
   of every cross-zone pair (the lower edge `key` wins, so the choice is
   deterministic), and reuses the result as a fixed-size node exactly like the
   per-container cache. A caught partition error (elkjs #183) takes the same path.
3. Cross-zone and cross-container edges are routed by the parent
   `INCLUDE_CHILDREN` pass; if that pass also throws, they are emitted as
   two-point `SceneEdge`s that the SVG renderer draws as straight connectors.
4. If the fallback still cannot give a container honest bands, that container is
   drawn **without** bands. An unbanded column is honest; a mislabelled band is not.

Cost of the gate, measured the same way as the table above (whole library
pipeline, elkjs pre-imported): `synthetic-2k` 1 332-1 724 ms and `synthetic-5k`
2 577 ms, against 926 ms and 1 575 ms when the native pass is accepted - the price
of laying the partitioned containers out a second time. Both fixtures now take the
fallback, and neither has an overlapping band left.

`src/layout/pipeline.test.ts` asserts the band geometry through the native path,
through `partitionFallback: 'always'`, and on the six-subnet fixture, whose bands
were wrong before this gate existed.

## Stability seeding (`previousPositions`)

A re-layout is seeded with the parent-relative boxes of the previous run, so a
re-scan moves as little as possible. What ELK actually does with that seed was
measured too, and the result changed the default:

| Option set on a seeded run | Does elkjs 0.12 read the seeded `x`/`y`? |
|---|---|
| `elk.interactive` + `layered.crossingMinimization.semiInteractive` (the design's set) | **no** - the laid-out result is byte-identical to an unseeded run |
| adding `crossingMinimization.strategy=INTERACTIVE` alone, or with `cycleBreaking=INTERACTIVE` | no |
| the full set: `elk.interactive` + `cycleBreaking` + `layering` + `crossingMinimization` + `nodePlacement` all `INTERACTIVE` | **yes** - flipping the seeded `y` of a group flips its drawn order |

The full set is honoured but it *drifts*: seeding a run with its own output moves
8 of 14 nodes, and a third run moves 6 more - it does not converge. It also takes
layer assignment away from the partitions, which is what draws the zone bands.

So the default seeded run uses the design's option set (`elk.interactive` +
`semiInteractive`), and stability comes from the model order, which is
deterministic by construction. Measured on a 3-subnet, 9-leaf estate:

| Change | Nodes whose position changed (of 14) |
|---|---|
| Re-layout of unchanged input, seeded with its own positions | **0** |
| One leaf moved from subnet A to subnet B, seeded | 6 - and never a node of the untouched third subnet |
| The same move, unseeded | 7 |

`LayoutOptions.strongInteractive: true` turns the full interactive set on for a
host that wants hand-placed nodes respected and accepts the drift. Both properties
are asserted in `src/layout/pipeline.test.ts`.

### The isometric path seeds a packing, not positions (`previousGrid`)

The grid packer keeps a survivor in its slot by replaying the previous run's
child ORDER, and an order is not a function of the boxes it produced: it comes
from edge affinity, and zone blocks are laid side by side rather than in reading
order. Recovering it by sorting the cached boxes top-left-first therefore gives a
plausible order, not the one that was used - and the boxes were read in the wrong
frame as well, since `toPositionMap` emits parent-relative boxes while the packer
works in absolute cells.

Measured on `fixtures/layout/seeded-demo-estate.json` (114 resources, 114 drawn
boxes) through `createMemoryLayoutCache`, counting boxes whose scene rectangle
moved:

| Scan | Before | After |
|---|---|---|
| Identical re-scan, cache seeded | **103**, then 35, 34, 35, 3 - never settles | **0**, and 0 on every further scan |
| Two resources removed, seeded vs unseeded | 101 vs 2 - seeding was harmful | 2 vs 2 |
| Two top-level resources added, seeded vs unseeded | - | **0 vs 11** |

So the cache value carries the packing: `LayoutCache.set` takes the serialised
`GridOrder` as an optional third argument and `LayoutResult.gridOrder` exposes it
to a host that persists layouts itself. A host that stores positions only keeps
working - the order is then read back out of the boxes, but accepted only when a
trial pack proves it draws the cached cells, so an unproven guess is dropped and
that host gets the unseeded layout instead of a re-flow. `src/layout/grid-stability.test.ts`
holds every figure above.

## Two engine details the measurement uncovered

- **`elk.nodeSize.constraints=NODE_LABELS` collapses every leaf to 0 x 0** unless
  ELK labels are emitted, which this package does not do (labels live in the
  scene, not in the ELK graph). Leaves therefore carry their `width`/`height` and
  no size constraint.
- **A partitioned container must give every child a partition index.** ELK only
  guarantees partition order when no node is left out, and a VPC normally holds
  zone-less children (a security group, a gateway). They share one trailing
  partition after the zones, which is what keeps each zone a single contiguous
  span in both the native and the fallback path.

## Zero-EPL fallback engine

`CLOUDMAP_LAYOUT_ENGINE=dagre` (or `engine: 'dagre'`) swaps elkjs for
`@dagrejs/dagre` per container plus a deterministic packer for siblings. It exists
for downstream users who object to elkjs's EPL-2.0 licence, and it is documented as
lower quality: no orthogonal routing (edges are polylines through dagre's points),
no partition support (zone bands are computed from the packed zone columns), and no
cross-container edge routing. Both engines are `optionalDependencies`: the package
imports each lazily and throws `E_LAYOUT_ENGINE_MISSING` only when the selected one
is genuinely absent.

## Isometric grid packer and cell-grid router

Measured 2026-09-14 on the same laptop, Node v24.13.1, no ELK involved at all
(`src/layout/grid.ts` and `src/layout/grid-router.ts` do not use it: `elk.interactive`
treats seeded positions as hints and ELK Layered has no route-only mode over fixed
coordinates, so a grid ELK did not place cannot be handed back to it).

Synthetic estate: one account, 3 regions, 5 VPCs each, every VPC holding `n` leaves
split over 2 zones, one leaf in five a `database` (a 2x1 cell). Median of 5 runs for
the packer, of 3 for the router.

| Estate | Extent (cells) | Pack | Re-pack with `previous` | 200 edges routed |
|---|---|---|---|---|
| 1 519 nodes | 157 x 101 | 5 ms | 4 ms | 419 ms |
| 2 029 nodes | 181 x 113 | 5 ms | 5 ms | 446 ms |

What the numbers say:

- **The packer is free.** Bottom-up shelf packing of 2k boxes costs about 5 ms, two
  orders of magnitude under the ELK pass it replaces in isometric mode. Re-packing
  with the previous layout is no more expensive - the stability rule reuses the
  remembered order and shelf width instead of searching for one.
- **The router is the cost**, at roughly 2.2 ms per edge on a 181 x 113 grid: A* over
  `(cell, direction)` states with a turn penalty is a wider search than a straight
  line. It scales linearly in edges, so an estate with as many edges as nodes is a
  few seconds and belongs in the worker, not on the UI thread. `maxExpansions`
  (40 000 states per edge) is the guard that keeps one pathological edge from
  stalling the pass; it draws an elbow instead and reports `fallback`.
- On both estates every edge routed cleanly: `fallback = 0` and `crossings = 0` -
  no connector had to be drawn through a box - while 16k/19k segments were shared
  between routes, which is the corridor merge doing its job rather than 200
  parallel lines one cell apart.

## The two budgets: 2 000 visible nodes, and the layout cache

Two figures were asked for and both are now measured rather than assumed: **a layout
at 2 000 visible nodes in under 3 s in a Web Worker**, and **a layout-cache hit rate
of at least 80 % from one scan to the next**. `scripts/bench-budgets.mjs` measures
both and exits non-zero when either is missed.

```
node scripts/bench-budgets.mjs                                          # every row, both budgets
node scripts/bench-budgets.mjs --measure iso fixtures/perf/10k.json --repeats 9
```

Every row runs in its own child process under a hard timeout, so a hang is a recorded
result. Each timing row runs ten times: the first is reported on its own as the
**cold** run (worker spawn, the 1.5 MB elkjs import, JIT warm-up) and the verdict is
taken on the **median of the nine warm ones**, with the whole sample list printed so
the spread is visible rather than summarised away.

**What "in a worker" means here, exactly.** `createNodeRunner()` runs
`@mihari/cloudmap/layout/worker` - the very same ESM module a browser Web Worker
loads - on Node `worker_threads` through the `web-worker` shim. Inside the worker: the
ELK pass and both structured clones, the graph out and the laid-out graph back.
Outside it: the plan, the summarisation, the pin pass and the scene build, because
wiring (1) of the architecture notes keeps those on the calling thread too. The
`2d-main` row is the identical work with the in-process runner, so the gap between the
two rows **is** the worker's price. It is still Node and not a browser; that gap is in
[what is not measured yet](#what-is-not-measured-yet).

### Machine

| | |
|---|---|
| Node | v24.13.1 |
| Platform | darwin / arm64 (the same Apple silicon laptop as the sections above, on battery-neutral load) |
| Measured against | `packages/cloudmap/dist/` - the built artefacts a host consumes, not the TypeScript sources |
| Date | 2026-09-14 |
| Command | `node scripts/bench-budgets.mjs --repeats 9` |

### Layout at 2 000 visible nodes

`fixtures/perf/10k.json` is new: 10 060 resources and 3 239 relationships over 1
account, 3 regions, 24 VPCs and 120 subnets, written by
`packages/cloudmap/scripts/gen-synthetic.mts` (`pnpm --filter @mihari/cloudmap run
gen:synthetic`). It is minified on disk where the 2k and 5k estates are indented:
pretty-printed it is 13 MB against 9.9 MB on one line, and nobody reads a
10 060-resource fixture by eye. Every row runs at `visibleNodeCap: 2000`, which is what
puts both fixtures at the ~2 000 visible nodes the budget is stated at: `synthetic-2k`
reaches 1 987 without summarising anything, `10k` reaches 1 998 by collapsing the rest.

| Row | Fixture | Visible | Plan + summarise | Median of 9 warm | Warm range | Cold | Peak RSS | Budget |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `2d-worker` | `synthetic-2k` (1 987 resources) | 1 987 | 125 ms | **307 ms** | 295 - 354 ms | 611 ms | 425 MB | met, ~10x headroom |
| `2d-main` | `synthetic-2k` | 1 987 | 138 ms | 294 ms | 285 - 343 ms | 564 ms | 367 MB | context |
| `iso` | `synthetic-2k` | 1 987 | 124 ms | **567 ms** | 563 - 598 ms | 617 ms | 255 MB | met, ~5x headroom |
| `2d-worker` | `10k` (10 060 resources) | 1 998 | 1 917 ms | **2 956 ms** | 2 926 - 3 041 ms | 3 577 ms | 709 MB | on the line - 2 of 9 warm runs over it, and the cold run |
| `2d-main` | `10k` | 1 998 | 1 896 ms | 2 920 ms | 2 891 - 2 979 ms | 3 436 ms | 623 MB | context |
| `iso` | `10k` | 1 998 | 1 879 ms | **3 058 ms** | 3 042 - 3 121 ms | 3 161 ms | 366 MB | **missed** - 9 of 9 warm runs over it |

Reproducibility: the whole suite was run four times back to back on the same laptop.
The medians, in run order (the first with 5 warm runs, the rest with 9):

| Row | Fixture | Run 1 | Run 2 | Run 3 | Run 4 (above) |
|---|---|---:|---:|---:|---:|
| `2d-worker` | `synthetic-2k` | 308 ms | 302 ms | 353 ms | 307 ms |
| `2d-main` | `synthetic-2k` | 329 ms | 290 ms | 300 ms | 294 ms |
| `iso` | `synthetic-2k` | 571 ms | 554 ms | 573 ms | 567 ms |
| `2d-worker` | `10k` | 2 918 ms | 2 999 ms | 3 062 ms | 2 956 ms |
| `2d-main` | `10k` | 2 854 ms | 2 869 ms | 2 865 ms | 2 920 ms |
| `iso` | `10k` | 3 019 ms | 2 990 ms | 3 036 ms | 3 058 ms |

The 2k rows repeat to within a few per cent. **The 10k rows do not clear the budget;
they straddle it**: one of the four runs put the 2D worker median over 3 000 ms and
three of the four put the isometric median over it. The budget line stays at 3 000 ms -
the estate that sits on it is named instead.

#### Re-measured 2026-09-15, after the isometric rewiring

The grid packer and the orthogonal router were wired into the isometric path and the
label rendering changed, so the two rows that sit on the line were measured again on the
same laptop and the same Node v24.13.1, against a freshly built `dist/`. Four full-suite
observations, run back to back:

| Command | iso `10k` median | `2d-worker` `10k` median |
|---|---:|---:|
| `--measure iso fixtures/perf/10k.json --repeats 3` | 3 012.7 ms (3/3 warm over) | not in this run |
| `--repeats 5` | 2 991.2 ms (0/5 warm over) | 2 860.8 ms (0/5 warm over) |
| `--repeats 3` | 3 008.9 ms (3/3 warm over) | 2 897.9 ms (0/3 warm over) |
| `--repeats 5` | 3 002.1 ms (4/5 warm over) | 2 831.2 ms (0/5 warm over) |

**The picture is unchanged by the rewiring.** The isometric 10k row still straddles
3 000 ms: 3 of the 4 run-medians are over it and 10 of the 16 warm runs are, in a band of
2 991 - 3 013 ms against the 2 990 - 3 058 ms the 2026-09-14 runs recorded. The 2D worker
10k row came in lower on this machine on this day (2 831 - 2 898 ms, no warm run over)
than on 2026-09-14 (2 918 - 3 062 ms, one run-median over) - which is the straddle seen
from the other side, not an improvement to claim: nothing in this change touches the 2D
path, and the row moves by more than its own distance to the line between sittings. Every
cold run on both 10k rows is still over (3 075 - 3 445 ms).

**The 2 000-visible-node rows pass with room to spare**, which is the figure the plan
actually committed to:

| Row | Fixture | Visible | Median (of 4 runs) | Budget |
|---|---|---:|---:|---|
| `2d-worker` | `synthetic-2k` | 1 987 | 307.9 / 308.7 / 309.9 ms | met, ~9.7x headroom |
| `2d-main` | `synthetic-2k` | 1 987 | 315 / 334.1 / 309.6 ms | context |
| `iso` | `synthetic-2k` | 1 987 | 557.7 / 553.5 / 550.2 ms | met, ~5.4x headroom |

Stage breakdown of the isometric path, from the `--repeats 5` run:

| Fixture | plan + summarise | pack | re-pack | route | Grid | Edges routed |
|---|---:|---:|---:|---:|---|---|
| `synthetic-2k` | 120.9 ms | 5.7 ms | 7.2 ms | 424 ms | 103 x 141 | 627, fallback 0, crossings 0 |
| `10k` | 1 859.7 ms | 16.2 ms | 13 ms | 1 107.9 ms | 274 x 213 | 1 178, fallback 0, crossings 0 |

So the router costs **0.68 ms per edge at 2k and 0.94 ms per edge at 10k** - it scales
with the edge count *and* with the lattice the A* searches, not linearly in edges alone.
The packer remains free (5.7 / 16.2 ms) and a seeded re-pack costs the same again rather
than more.

**What it would take to put the isometric 10k row under 3 s.** Of its 3 002 ms,
1 860 ms (62 %) is `buildPlan` + `summarisePlan` over all 10 060 resources - shared with
the 2D path and not isometric at all - and 1 108 ms (37 %) is the router. Three honest
options, none of them a threshold change:

1. **Bound the router's input.** At 0.94 ms an edge, routing 200 fewer connectors buys
   ~190 ms. Routing only edges with both ends visible after summarisation, or capping the
   per-edge A* budget and falling back to a straight line, are the two levers; both trade
   drawing quality for time, and today's run needs neither fallback (`fallback = 0`).
2. **Make `summarisePlan` cheaper.** The single biggest win, and it would move *both*
   10k rows off the line at once, because `visibleNodeCap` bounds what the engine sees
   and not what the pipeline reads. It is a pipeline change, not a renderer one.
3. **Accept the row as a stretch measurement.** The committed budget is 2 000 *visible
   nodes*, and at 2 000 visible nodes the isometric path finishes in 550 ms. The 10k row
   is a 10 060-resource estate capped to 1 998 visible nodes - a different, harder
   question that the budget never asked.

Moving `packGrid` / `routeGrid` into a worker is *not* on that list: both are pure and a
host could do it today, but it would remove 1.1 s from the blocked UI thread without
removing a millisecond from the wall time this budget measures.

What the numbers say:

- **At 2 000 visible nodes the budget is met by a factor of ten.** 307 ms in the worker
  on an estate of 1 987 resources. The budget as written is not close, and none of the
  work below changes that.
- **On the 10 060-resource estate, two thirds of the time is spent before ELK is
  called.** 1 917 ms of the 2 956 ms is `buildPlan` + group-by + `summarisePlan` over
  all 10 060 resources - measured on its own, and the same figure appears on the iso row
  (1 879 ms) because both projections share that stage. `visibleNodeCap` bounds what the
  ENGINE sees; it does not bound what the pipeline reads. So the 10k figure is not a
  layout budget at all, it is a summarisation budget, and that is where the headroom is.
  It also runs on the calling thread whichever runner is passed, so the worker does not
  protect a host's UI from it.
- **The worker costs 1 - 4 %.** 307 ms against 294 ms at 2k, 2 956 ms against 2 920 ms at
  10k: that gap is the structured clone of the graph out and of the laid-out graph back.
  Moving the ELK pass off the main thread for that is a good trade, but a host should not
  expect the worker to make a layout *faster* - it never does.
- **Isometric is slower than 2D, and on the 10k estate it misses the budget.** 567 ms
  against 294 ms at 2k (1.9x) and 3 058 ms against 2 920 ms at 10k (1.05x). The packer is
  free: 5.8 ms at 2k and 15.4 ms at 10k for a 274 x 213 lattice, and a re-pack seeded with
  the previous floor plan costs the same again (6.7 ms / 13.5 ms) rather than more, which
  is the stability rule of `grid.ts` paying for itself. **The whole isometric cost is the
  router**: 430 ms for 627 connectors at 2k (0.69 ms each) and 1 144 ms for 1 178 at 10k
  (0.97 ms each). Every edge routed cleanly on both estates - `fallback = 0`,
  `crossings = 0`, so no connector was drawn through a box and no search ran out of
  budget. An orthogonal A* per edge is simply a wider search than asking ELK for
  everything at once, and it is the price of a floor plan ELK cannot produce.
- **Every cold run on the 10k estate is over budget** (3 161 - 3 577 ms). The first layout
  after a page load pays the elkjs import and the worker spawn on top of everything above.
  A host that wants the first map inside 3 s has to start the worker before the user asks
  for the map, not when they do.
- **The 10k estate takes the partitioning fallback** (`usedPartitionFallback: true`) where
  the 2k one does not, so its partitioned containers are laid out twice - the cost the
  [partitioning gate](#partitioning-gate-elkjs-183) section already prices.

One quality observation the timings surfaced, recorded because it is also what makes the
pass cheaper than it was. The whole-pipeline row of 2026-09-08 reported
`stats.straightEdges === 0` on `synthetic-2k`; today the same fixture reports **621 of
635**, and `10k` reports 819. `pack.ts` now sends dense containers to `rectpacking`, and
`edgesByContainer` leaves out every edge with an end inside one, because elkjs rejects a
whole graph when an edge names a node its layered run cannot find. Those connectors are
drawn as straight two-point lines instead of being routed. That is a large part of why the
whole pipeline over `synthetic-2k` now costs 307 ms where the September measurement of the
same thing recorded 0.8 - 1.1 s: the layered run is doing materially less work. This page
records it rather than resolving it - whether packing dense containers is worth losing
their edge routing is a rendering decision, not a timing one.

### Layout cache, scan to scan

The cached unit is one **container's subtree**: when a container's content hash is
unchanged since the cached layout, its subtree is laid out once and reused as a
fixed-size node in the parent pass (layout cache key
= `sha256(sortedChildIds + sortedEdgeKeys + options)`). `scripts/lib/layout-cache-hits.mjs`
computes that content hash and hands it to the package's own `layoutCacheKey()`, so the
key under measurement is the shipped one; the hit rate is then the share of the
containers the NEW scan must lay out whose key the cache already holds. A container
that appeared is a miss, one that disappeared is never looked up.

The scan-to-scan delta is a **leaf recycle**: a share of the estate's leaves come back
with new ids in the same containers, and every relationship that named one is
re-pointed - an instance an autoscaler replaced is a new resource doing the same job.
Containers are never recycled, because a subnet does not come back under a new id. Two
spatial distributions of the same magnitude are measured, and the distinction turns out
to matter more than the magnitude:

- **clustered** - the churn lands in as few containers as it can, which is what an
  autoscaling group does;
- **scattered** - the same count spread evenly over the whole estate by a fixed stride,
  the worst case a per-container cache can be handed.

`fixtures/perf/10k.json`, 149 containers, deterministic (the same numbers come out of
every run):

| Churn | Leaves recycled | Containers hit | Hit rate | Through `createMemoryLayoutCache()` (32 entries) | Sized to the estate | One whole-estate key |
|---|---:|---:|---:|---:|---:|---:|
| clustered 0.5 % | 50 | 147/149 | **98.7 %** | 21.5 % | 98.7 % | 0 % |
| clustered 1 % | 99 | 146/149 | **98.0 %** | 21.5 % | 98.0 % | 0 % |
| clustered 2 % | 198 | 145/149 | **97.3 %** | 21.5 % | 97.3 % | 0 % |
| clustered 5 % | 496 | 141/149 | **94.6 %** | 20.8 % | 94.6 % | 0 % |
| scattered 0.5 % | 50 | 105/149 | 70.5 % | 14.1 % | 70.5 % | 0 % |
| scattered 1 % | 99 | 84/149 | 56.4 % | 12.8 % | 56.4 % | 0 % |
| scattered 2 % | 198 | 55/149 | 36.9 % | 7.4 % | 36.9 % | 0 % |
| scattered 5 % | 496 | 30/149 | 20.1 % | 4.7 % | 20.1 % | 0 % |

**The budget is met on clustered churn and missed on scattered churn.** The verdict row
is clustered 1 % - 98.0 %, comfortably over the 80 % floor - and the model was fixed
before the first measurement rather than after it. The honest reading is that the
floor holds for the churn shape a real estate has and **not** for uniform churn: spread
the same 99 recycled leaves evenly and the rate falls to 56.4 %, under the floor, and at
2 % it is 36.9 %. Nothing here tunes that away; the number is the finding. What it says
about the design is that the cache pays off exactly when churn is *local*, which is the
normal case, and that a scan which touches every subnet at once is a full re-layout
whatever the cache does.

Two findings the same table carries, both worth acting on:

- **`createMemoryLayoutCache()`'s default of 32 entries is far too small for a real
  estate.** This estate has 149 containers, so a cache at the shipped default answers
  21.5 % of the lookups where the algorithm allows 98.0 % - the LRU evicts four fifths
  of the previous scan before the next one asks for it. `MemoryLayoutCacheOptions.maxEntries`
  fixes it (the "sized to the estate" column is the same run with `maxEntries` set to the
  container count), but a host that takes the default gets a cache that mostly misses.
  Either the default rises or the documentation has to say this out loud; this page is
  the saying.
- **`pipeline.ts` caches one whole-run entry, not one per container.** `layout()` takes a
  single `cacheKey` and stores the whole `PositionMap` under it, so the moment anything
  in the estate changes the key changes and the single entry is dead - the last column,
  0 % in every row, measured the same way as the rest. That entry is still worth having
  (it is what makes an unchanged re-render free), but the 80 % figure above is the hit
  rate of the per-container cache the design specifies, and nothing in the package
  implements that granularity yet.

## Bundle

Measured on the same machine, from `pnpm -r build`, on 2026-09-08. The browser budget
of the architecture notes is **120 kB gzip for `./view` + `./render`, Tier-1 `<symbol>`
sprite included**; the gate is `size-limit` 13.0.3 (`@size-limit/file`), configured in
`.size-limit.mjs` at the workspace root:

```
pnpm -r build && pnpm exec size-limit
```

| Check | Limit | 2026-09-14 (gzip) | 2026-09-08 (gzip) |
|---|---|---:|---:|
| `./view` + `./render` | 120 kB | 105.6 kB | 91.46 kB |
| `./view` alone | 120 kB | 94.46 kB | 88.81 kB |

Superseded by the 2026-09-15 re-measurement two paragraphs down; the current figure is
there, not here.

Re-measured on 2026-09-14 (P3.5-PKG-5, drawn-node chrome and the blueprint watermark):
104.92 kB before that change, 105.6 kB after, so the chrome and the watermark cost
**0.68 kB gzip** together and the pair sits at 88 % of the budget. The budget line in
`.size-limit.mjs` was therefore left alone; the rule is that a budget change ships as a
stated decision in the same PR, not that it ships for a figure that still fits. The
larger jump since 2026-09-08 is not this change: it is the work merged between the two
dates, and the per-subpath table below still carries the older run's numbers.

Re-measured 2026-09-15, after the isometric rewiring (grid packer + orthogonal router on
the iso layout path, new isometric label rendering), from a fresh `pnpm -r build`:

| Check | Limit | 2026-09-08 | 2026-09-14 | 2026-09-15 | Headroom |
|---|---|---:|---:|---:|---:|
| `./view` + `./render` | 120 kB | 91.46 kB | 105.6 kB | **112.84 kB** | 7.16 kB (5.97 %) |
| `./view` alone | 120 kB | 88.81 kB | 94.46 kB | **101.39 kB** | 18.61 kB (15.5 %) |

**Decision: the 120 kB line stays where it is, and the figure that is eating it is
recorded here instead.** The rule this file has followed since 2026-09-14 is that a
budget change ships as a stated decision in the same change, never as a CI surprise -
and the corollary is that a budget is not raised for a figure that still fits. 112.84 kB
fits. Raising the line today would be pre-approving render work nobody has measured yet.

What is consuming the headroom, weighed on its own out of the closure the gate globs:

| Modules in the `./view` + `./render` closure | Raw | Gzip measured alone |
|---|---:|---:|
| `src/render/iso/*` in `chunk-NBGUG2ZN.js` (painter, labels, connectors, planes, walls) | 8.6 KB | 2.93 kB |
| `src/render/iso/project.ts` + `src/icons/iso/*` in `chunk-3IPDX6E7.js` | 5.8 KB | 2.22 kB |
| everything isometric in the browser closure | 14.4 KB | **5.15 kB** |

The pair grew 7.24 kB gzip between 2026-09-14 and today, and the isometric render modules
weigh 5.15 kB of the closure as it stands - the rest is `src/render/svg.ts` (6.99 kB alone,
23.6 KB raw) growing to paint the isometric scene. Those are *measured* sizes of what is in
`dist/` now, not a diff of two builds: the older `dist/` is not kept, so the 7.24 kB is the
honest delta and the 5.15 kB is the honest attribution, and they are not the same number.

Re-measured again later on 2026-09-15, after the Azure and GCP provider packages landed
(phase 7, first wave), from a fresh `pnpm -r build`:

| Check | Limit | 2026-09-14 | 2026-09-15 (iso) | 2026-09-15 (azure+gcp) | Headroom |
|---|---|---:|---:|---:|---:|
| `./view` + `./render` | 120 kB | 105.6 kB | 112.84 kB | **117.78 kB** | 2.22 kB (1.85 %) |
| `./view` alone | 120 kB | 94.46 kB | 101.39 kB | **106.32 kB** | 13.68 kB (11.4 %) |

**What ate the 4.94 kB, measured and not inferred.** The `./view` + `./render` closure is
11 files. One of them, `chunk-4FOF5U22.js`, is 431,809 bytes raw and **44.2 kB gzip** — by
far the largest — and it carries 227 `microsoft.*/` references and 250 `*.googleapis.com`
references. The Azure and GCP type registries are in the closure every map viewer
downloads. A browser rendering an AWS-only estate is fetching ~171 Azure rows and ~196 GCP
rows it will never resolve against.

**The recommendation, and it is not "raise the line".** At 1.85 % of headroom the next
render change does not fit, so a decision is due — but the honest one is to take the
per-provider registries OUT of the eager closure and load a provider's rows when a scene
actually contains that provider, which recovers far more than the 4.94 kB that arrived
today. Raising the 120 kB line instead would bank a regression: it would make every viewer
of every estate permanently pay for four providers to see one. `.size-limit.mjs` is
deliberately left untouched pending that call.

**Resolved 2026-09-15 — the registries are out.**
`src/registry/index.ts` used to read `createRegistry([...AWS_TYPES, ...AWS_SYNTHETIC_TYPES,
...AZURE_TYPES, ...GCP_TYPES, ...K8S_TYPES])`, and because `resolveIcon` defaults to a
provider built on that registry, anything touching an icon pulled all five tables. The
Azure and Google tables now load on demand, keyed by the providers a plan actually
contains — in `layout()`, which is already async, so the synchronous render path never
needs them.

| Check | Limit | before | after | Headroom |
|---|---|---:|---:|---:|
| `./view` + `./render` | 120 kB | 118.06 kB | **108.04 kB** | 11.96 kB (9.97 %) |
| `./view` alone | 120 kB | 106.32 kB | **96.58 kB** | 23.42 kB (19.5 %) |

**The drop is 10.02 kB, not the 5.49 kB the two tables weigh**, and the surplus is worth
understanding: splitting the barrel into `registry/index.ts` + `registry/core.ts` also took
the IaC alias tables out of the viewer closure. They were reachable only because
`defaultRegistry` and `resolveIacType` lived in the same module, and esbuild assigns chunks
by module reachability, not by symbol. A barrel is a bundling decision, not just an
ergonomic one.

The split is enforced, not merely done: `scripts/check-browser-graph.mjs` asserts the
`./view` + `./render` closure carries no provider table, and it runs in CI's `size` job. It
was proved to have teeth by re-attaching the Azure table in a scratch build and watching it
go red.

**What moving AWS too would buy, measured on a scratch patch and then reverted: 78.77 kB
and 67.31 kB** — another 29 kB. It is a three-line change in `registry/core.ts` and
`registry/lazy.ts`, but it is not self-contained: `packages/aws/src/normalize/registry.ts`
does `defaultRegistry.with(AWS_EXTRA_TYPES)` and would need an `./registry/aws` subpath,
the same provider-package rewiring Azure and Google just took. AWS stays eager pending that
call.

**The consequence, stated plainly for whoever ships the next render feature.** Headroom
on the binding row went from 14.4 kB (12 %) to 7.16 kB (5.97 %) to 2.22 kB (1.85 %) across
two phases: it has all but gone.
The isometric painter cost 5.15 kB. A second feature of that size does not fit under
120 kB. The next change to `src/render/` should measure `pnpm exec size-limit` *before*
it is written, and if it does not fit, the choice to make is lazy-loading a format out of
the `./view` closure or raising the line deliberately in `.size-limit.mjs` with the
reason written into the file - not discovering it in CI.

The ESM build is code-split, so a subpath is its entry plus the `chunk-*.js` siblings it
imports, and two subpaths loaded on the same page share those chunks. `.size-limit.mjs`
therefore weighs the *union of the module closures* rather than two entry files — which
is also why the two rows stay close: `./view` already contains the renderer, and the
union adds little beyond the exporter registry and the formats only it pulls in.

Per subpath, closure of the ESM artefacts:

| Subpath | Modules | Raw | Gzip |
|---|---:|---:|---:|
| `.` | 10 | 498 KB | 69.6 kB |
| `./iac` | 7 | 494 KB | 65.9 kB |
| `./layout` | 12 | 658 KB | 94.0 kB |
| `./render` | 8 | 605 KB | 79.9 kB |
| `./icons` | 6 | 591 KB | 75.0 kB |
| `./view` | 9 | 636 KB | 88.8 kB |
| `./protocol` | 6 | 57 KB | 17.5 kB |
| `./policy` | 2 | 17 KB | 5.2 kB |
| `./layout/worker` | 4 | 6 KB | 2.6 kB |
| `./layout/worker-inline` | 4 | 5 KB | 2.2 kB |

Two data files dominate every figure and compress well: the generated CloudFormation type
registry (366 KB of JSON) and the Tier-1 icon sprite (164 KB of SVG source). They are one
chunk each, shared by every subpath that needs them — which is the whole reason splitting
is on. `elkjs` is never in these numbers: it is an external dependency the worker chunk
pulls in lazily (~1.4 MB in a Vite build, loaded only when a layout runs).

A real Vite application built against the packed tarball — `./view` + `./layout` +
wiring (1) of the layout worker — emits a 118 kB gzip entry chunk and a separate
1.4 MB worker chunk. That build runs on every `node scripts/pack-smoke.mjs`.

CommonJS cannot code-split, so the `.cjs` artefacts are self-contained and each repeats
the shared data: `index.cjs` 74.8 kB gzip, `layout.cjs` 85.9 kB, `render.cjs` 72.9 kB.
Only a `require()`-based host loads them, one subpath per process, so the duplication
costs disk (4.2 MB of `dist/`, a 1.5 MB tarball) and never bandwidth.

## What is not measured yet

- A **nightly perf job**. `fixtures/perf/10k.json` exists and is measured above, but
  nothing runs `scripts/bench-budgets.mjs` on a schedule, so the 10k rows that sit on
  the 3 s line are only re-checked when somebody re-checks them by hand.
- Layout inside a real browser Web Worker (the numbers above are Node `worker_threads`
  running the same worker module through the `web-worker` shim); the algorithm is
  identical, the difference is the engine's JIT and the transfer cost of the scene,
  which is a few hundred kB of JSON at 1 500 nodes.
- The **isometric path off the main thread**. `packGrid` and `routeGrid` are pure and
  need no ELK, so nothing stops a host running them in its own worker - but the package
  ships no worker protocol for them, and the iso rows above are therefore in-process.
  With the router at ~1.1 s on the 10k estate that is 1.1 s of blocked UI thread for a
  host that does the obvious thing.
- The SVG painter's back-to-front ordering on top of the isometric scene (the packer,
  the router and the scene build are measured above; serialising the scene is not).
- **No renderer-adapter threshold.** ADR-17 deleted `@mihari/cloudmap-renderer-g6` and
  its decision memo outright, so the ~2 000-visible-node trigger it asked for is
  deliberately not measured here and will not be. Nothing in this repository imports
  `@antv/g6` or names that package.
- Whether the browser budget still holds once the Tier-2 icon providers are wired:
  they are fetched at run time and served by the host, so they should never enter
  `dist/`, but nothing measures that yet.
