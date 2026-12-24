# @mihari/cloudmap

The engine: a vendor-neutral, dependency-light library that turns cloud inventory into a
typed topology graph and draws it. Model and identity, Terraform / OpenTofu importers,
containment and diffs, a filter language, layout, SVG / PNG / JSON renderers, a
framework-agnostic viewer, the signed `cloudmap.snapshot/v1` wire contract, and a Tier-1
icon set — with no cloud SDK, no network call and no credential anywhere in the package.

What a human draws lives beside all that and never inside it: a map is an observation, a
blueprint is an assertion, and no code path here turns the second into the first — see
[Observation and assertion](#observation-and-assertion).

```sh
npm i @mihari/cloudmap
```

> This project is not affiliated with, endorsed by, or connected to Amazon Web Services,
> and it is unrelated to the AWS service named Cloud Map. The bare `cloudmap` name on npm
> is an unrelated package; the command line here is `npx @mihari/cloudmap-cli`.

## Philosophy: never reinvent an engine that already exists

Every hard part of this problem has a mature solution, and the value of this package is
in the *domain* — cloud resource identity, containment, drift, scrubbing — not in
rewriting graph theory. So:

| Hard part | What we use | Why not our own |
|---|---|---|
| Compound layered layout with orthogonal edge routing | **elkjs** (the ELK layout kernel) | Two decades of research on layered drawing; a hand-rolled layout is bad in ways that only show up on a customer's 2 000-node estate |
| Attribute-level deltas between two snapshots | **jsondiffpatch** | Reversible deltas and formatters we would otherwise rebuild badly |
| Pan / zoom / fit in the browser | **d3-zoom** + **d3-selection** | Wheel, trackpad, touch and pointer-capture edge cases across browsers |
| SVG → PNG | **@resvg/resvg-js** (optional) | A correct SVG renderer is a multi-year project |
| Schema validation and JSON Schema generation | **zod** | One source of truth for types, runtime validation and the published schema |
| Ed25519 signatures, gzip | **WebCrypto** + **Compression Streams** (platform) | Node ≥ 22.13 ships both; a crypto dependency would be a liability, not an asset |
| Attribute semantics for Terraform types | a ported rule table from **inframap** | That table is years of accumulated field knowledge; we carry its notice |

What *is* ours, because nothing off the shelf does it: the resource identity recipe (the
same EC2 instance gets one id whether it came from a state file or a live API), the
containment tree, the scrubber, the filter grammar, the scene graph and its deterministic
SVG serializer, and the wire protocol.

Two corollaries you can rely on. **Optional engines stay optional**: `elkjs`,
`@dagrejs/dagre` and `@resvg/resvg-js` are imported lazily, and their absence raises a
typed error (`E_LAYOUT_ENGINE_MISSING`, `E_PNG_UNAVAILABLE`) rather than crashing at
import. And **nothing is vendored that we are not licensed to vendor**: vendor icon sets
outside Tier 1 are fetched by the host at run time, never shipped in this tarball.

## Standalone examples

No account, no credential, no network. Each example is one command line.

```sh
# a Terraform plan becomes a diagram, in one command
terraform show -json plan.tfplan > plan.json
npx @mihari/cloudmap-cli import tf --plan plan.json --format svg

# or keep the snapshot, and render it separately with the render options
npx @mihari/cloudmap-cli import tf --plan plan.json -o graph.json
npx @mihari/cloudmap-cli render graph.json --format svg -o map.svg

# browse it locally, on the loopback interface only
npx @mihari/cloudmap-cli serve graph.json
```

The same for a state file, plus the two commands worth knowing:

```sh
npx @mihari/cloudmap-cli import tf --state terraform.tfstate -o today.json
npx @mihari/cloudmap-cli validate today.json          # against cloudmap.snapshot/v1
npx @mihari/cloudmap-cli diff yesterday.json today.json   # markdown, or --format text|json
```

And the library, from Node or a browser bundle:

```ts
import { importTerraform } from '@mihari/cloudmap/iac';
import { layout } from '@mihari/cloudmap/layout';
import { renderSvg } from '@mihari/cloudmap/render';

const { snapshot } = await importTerraform(JSON.parse(await readFile('plan.json', 'utf8')));
const { scene } = await layout({ resources: snapshot.resources, relationships: snapshot.relationships });
const svg = renderSvg(scene, { snapshotId: snapshot.id });
```

Every step is a pure function over data you supply: the importer never reads a cloud, the
layout never reaches the network, and the serializer is byte-deterministic — the same
scene renders to the same bytes, which is what the golden tests assert.

## Subpaths

| Subpath | Contents | Format |
|---|---|---|
| `@mihari/cloudmap` | `Resource` / `Relationship` / `Snapshot` / `View` schemas and types, `resourceId` and `contentHash`, kinds and categories, the type registry (`resolveType`), containment, `diffSnapshots`, entity linking, the scrubber, the filter grammar (`parseFilter`, `compileFilter`), the `SceneGraph` types | dual CJS + ESM |
| `@mihari/cloudmap/iac` | `importTerraform` and the format-specific readers (raw `tfstate` v4, `terraform show -json` state and plan), OpenTofu aliases, the plan overlay, the redaction report — plus `importCfn` (CloudFormation / SAM, short-form intrinsics included), `importCdk` (a `cdk synth` cloud assembly) and `importPulumi` (a `DeploymentV3` stack export, refused outright when it was produced with `--show-secrets`) | dual |
| `@mihari/cloudmap/layout` | `layout()` — the whole pipeline: grouping, summarisation, ELK passes, per-container and partition fallbacks, position cache, the post-layout pin pass (`pin`, `pinStatuses`, `prunePins`), `createInProcessRunner` / `createNodeRunner` / `createWebRunner`, and the zero-EPL dagre engine | dual |
| `@mihari/cloudmap/layout/worker` | the ESM Web Worker entry that owns one ELK instance | ESM only |
| `@mihari/cloudmap/layout/worker-inline` | `createInlineWebRunner({ moduleUrl, elkUrl })`: the same worker from a `Blob` URL, no bundler anywhere — you serve the two files and name them | ESM only |
| `@mihari/cloudmap/render` | `renderSvg`, `renderJson`, `renderPng`, `renderDrawio`, `renderD2`, `renderMermaid`, `escapeLabel` and the `Exporter` registry (`exportScene`, `listExporters`) | dual |
| `@mihari/cloudmap/view` | `createViewer(container, scene)`: mount, pan / zoom / fit, hover and select events, search-and-dim, group-by, overlay badges / pins / arcs, `attachMinimap()`, `destroy()` | ESM only |
| `@mihari/cloudmap/protocol` | the `cloudmap.snapshot/v1` envelope, chunking and gzip, Ed25519 `sign` / `verify`, key fingerprints, sequence numbers, config and error responses | universal ESM + a Node dual build |
| `@mihari/cloudmap/icons` | the Tier-1 `<symbol>` sprite, the provider resolution chain, categories and attribution | dual |
| `@mihari/cloudmap/policy` | the least-privilege AWS IAM policy and Kubernetes RBAC a discovery agent needs, with validators | dual |
| `@mihari/cloudmap/manual` | the manual intent layer over an observation: the twelve op kinds and their closed field allowlist (`parseManualOp`), minting (`mintOp`, `reviseOp`, `withdrawOp`, `mintManualNodeId`), last-write-wins reconciliation (`reconcile`, `effectiveOps`), fractional ordering (`generateKeyBetween`), `compose()` and `composedLayoutInput()`, `promote()` and `diffManual()` | dual |
| `@mihari/cloudmap/blueprint` | the authored `cloudmap.blueprint/v1` document: schema and `Annotation`, `validateBlueprint` / `safeValidateBlueprint`, `blueprintId` / `stampBlueprintId` / `verifyBlueprintId`, the eleven pure ops (`addNode` … `removeAnnotation`), `seedBlueprint()` and the generated JSON Schema | dual |
| `@mihari/cloudmap/otel` | telemetry builders: OTel resource attributes → entities (`entitiesFromAttrs` and the log-record / span adapters `entitiesFromLogRecord` / `entitiesFromSpan`), the batch linker `linkEntities`, `summariseSignalPresence` for the coverage overlay, `splitKsmClusters` and `buildKsmTree` (kube-state-metrics last-values → one synthetic tree per cluster) and `inferServiceEdges` (services map → `depends_on` edges) | dual |
| `@mihari/cloudmap/pricing` | estimated **list price**, never a bill: the four confidence tags (`live`, `static`, `usage`, `free`), the `PriceSource` interface with `catalogueSource` / `cachedPriceSource` / the optional `awsPricingApiSource`, the declarative cost-model catalogue (`COST_MODELS`, `costModelFor`, `parseCostModel`) and `estimate()` / `rollUp()` / `priceQueries()`, which return a breakdown with its assumptions and keep the usage-dependent and unpriced counts as first-class values | dual |
| `@mihari/cloudmap/schema/snapshot.v1.json` | the generated JSON Schema of a snapshot | JSON |
| `@mihari/cloudmap/schema/blueprint.v1.json` | the generated JSON Schema of an authored document | JSON |

Dual subpaths are `require()`-able from a CommonJS host: the two ESM-only dependencies
inside them (`jsondiffpatch`, `potpack`) are bundled into the `.cjs` artefacts, so a
`require('@mihari/cloudmap/layout')` never hits `ERR_REQUIRE_ESM`. `./view` is ESM only
because it is browser-only, and `./layout/worker` because a Worker is a module.

Wiring the layout worker in a browser — the bundler resolves it, never a bare specifier
inside `new URL()`:

```ts
// Vite
import LayoutWorker from '@mihari/cloudmap/layout/worker?worker';
createWebRunner({ createWorker: () => new LayoutWorker() });

// webpack 5
createWebRunner({ createWorker: () => new Worker(new URL('@mihari/cloudmap/layout/worker', import.meta.url), { type: 'module' }) });

// no bundler at all — a playground, a static viewer
import { createInlineWebRunner } from '@mihari/cloudmap/layout/worker-inline';
createInlineWebRunner({
  moduleUrl: '/vendor/cloudmap/layout-worker.js',
  elkUrl: '/vendor/elkjs/elk.bundled.js',
});
```

The second URL is not optional and used to be missing: the worker reaches elkjs through
the bare specifier `elkjs/lib/elk.bundled.js` — which is what lets a bundler inline the
engine, and what a browser cannot resolve on its own. Serve both files yourself; the
engine makes no outbound call (`docs/egress.md`), so neither URL should be a CDN you do
not control. Omit `elkUrl` only when the page carries an import map for that specifier.
The elkjs bundle is over 1 MB before gzip, which is why this runner is opt-in: it is
fetched when the worker starts, not when the page loads.

### Hand placements

A user drags a node, and the next scan has to put it back where they left it. Seeding
ELK with the drop point is measured and refused: only the full interactive option set
reads the seeded coordinates, and it drifts — re-laying an unchanged graph out under it
moves nodes and never converges, so the node comes back somewhere else on the next scan
and somewhere else again on the one after. `LayoutOptions.strongInteractive` stays what
it was, an opt-in for hosts that want ELK's own reading of seeded coordinates, and is
never how this engine honours a placement (ADR-18).

What honours it instead runs **after** ELK, on the geometry it produced:

```ts
import { layout, prunePins } from '@mihari/cloudmap/layout';

const pins = { [nodeId]: { viewId: 'prod', parentId, box: { x: 240, y: 96, w: 160, h: 80 }, pinnedAt: Date.now() } };
const { scene, stats } = await layout({ resources, relationships, view }, { pins });
// stats.appliedPins / stats.stalePins / stats.absentPins
```

The pass moves only what it must: a pinned node goes back to its stored box, its
container grows around it (right and bottom only), **unpinned** siblings are pushed out
of the way along `+x` because the graph flows right, and only edges incident to
something that moved are re-routed — every other edge keeps the orthogonal route ELK
computed, down to the object identity. Given no applicable pin it hands the input
straight back, by reference.

- **A pin is one entry of a map the host already has.** `Pin.box` is parent-relative —
  the frame `PositionMap` and the layout cache already speak.
- **ELK never sees a pin,** so a pin changes no ELK input and no `layoutCacheKey`: an
  estate hits the same cached layout whether the host holds pins or not, and the pins are
  applied on top of the hit.
- **A pin is valid for exactly one `(viewId, parentId)` pair**, because both change what
  the stored box means. When either moves the pin is `stale` — a state the host can show
  and the user can clear, never a silent no-op. A pin whose node is not in this run is
  `absent`, not dropped: a resource that vanishes for one scan and returns comes back
  where its owner put it. `pinStatuses(graph, pins)` reports all three without laying
  anything out.
- **Age is the only thing that drops a pin.** `prunePins(pins, { now })` keeps
  `PIN_RETENTION_MS` = 30 days by default.

Blueprints need no pin pass: their geometry is total, so there is no engine placement to
override (see below).

## Observation and assertion

**A map is an observation; a blueprint is an assertion.** Every position on a map was
computed from what an agent saw and signed. Everything under `./manual` and
`./blueprint` is what a *human* said instead, and the boundary between the two is the
whole design (ADR-15/16):

- `./manual` never edits the observation. It is an append-only log of intents *beside* a
  snapshot, and `compose()` returns a `ComposedView` — never a `Snapshot`.
- `./blueprint` has no observation underneath at all: a self-contained document that
  carries its own resources, its own edges and its own geometry.
- **`seedBlueprint()` goes one way only.** It reads an observation and writes an
  authored document; `seededFrom` is free text and not a link, nothing re-reads it, and a
  document whose source has since changed is not stale — it is a design, and designs do
  not drift.
- **No code path in this package turns drawn data back into a `Snapshot`.** There is no
  inverse of `compose()` and no inverse of `seedBlueprint()`. Nothing drawn is ever
  hashed into a `contentHash`, signed, or pushed through `./protocol` — which is what
  keeps a hand-typed label out of a resource-change history.

### `./manual` — an append-only log of intents

Twelve op kinds — `node.add`, `node.rename`, `node.reparent`, `node.hide`,
`node.promote`, `edge.add`, `edge.hide`, `pin.set`, `note.add`, `note.edit`,
`note.remove`, `cost.assume` — over a **closed** allowlist of six ownable fields:
`label`, `parentId`, `hidden`, `pin`, `note`, `costAssumption`. The idea is Kubernetes
Server-Side Apply field ownership, with no Kubernetes code in it. The allowlist is
enforced by zod at parse time, so an op naming `state`, `tags` or `cost` does not parse:
there is no route by which an assertion reaches an observed field.

```ts
import { compose, composedLayoutInput, mintManualNodeId, mintOp } from '@mihari/cloudmap/manual';
import { layout } from '@mihari/cloudmap/layout';

const nodeId = await mintManualNodeId('aws', '123456789012');
const log = [mintOp({ op: 'node.add', field: 'label', nodeId, label: 'planned cache' }, { actor: 'ana' })];

const view = compose(snapshot.resources, snapshot.relationships, log);
const { scene } = await layout(composedLayoutInput(view, snapshot.relationships, { drawnScope: { provider: 'aws', account: '123456789012' } }));
```

- **One id space.** A drawn node's id comes from the engine's own
  `resourceId(provider, 'cm::Manual', account, 'manual:<uuid v7>')`, so it is the same
  26-character base32 string an observed resource carries and edges, filters, overlays
  and a host's finding-to-resource resolution keep working unchanged. The uuid v7 is
  vendored, about 25 lines of RFC 9562 §5.7 — the engine has no uuid dependency and does
  not gain one for this. An id is never derived from the label: a rename replaces an
  owned field, it does not delete and re-create a node with its pins, notes and edges.
- **Last-write-wins per slot**, the rule ported from Excalidraw. A slot is the target
  plus the field it owns (`node|<id>|label`, `note|<id>|<noteId>`, `edge|<key>|hidden`);
  structural assertions own no field and get their own. The winner is the higher
  `version`, then the **lowest** `versionNonce`, then the later `updated`, then the
  lowest `opId` — a total order, which is what makes `reconcile()` commutative and
  idempotent whatever order the rows arrived in. A wall clock alone would not be.
- **Nothing is ever removed from the log.** `withdrawOp()` appends a tombstone; the row
  stays so no older revision can win on the next merge. `effectiveOps()` is the
  reconciled log without the tombstones — the intents that currently apply.
- **`compose()` returns a view.** `ComposedNode` carries `origin`, `owned` (which of the
  six fields the operator currently asserts), `notes`, `pin`, `costAssumption`,
  `promotedTo`, and `resource` — the observation behind it, `undefined` for a drawn node,
  which never gains one here.
- **`composedLayoutInput()`** hands that view to `layout()` with drawn rows marked
  `provenance.source: 'manual'`, which is the *only* thing that makes a row a drawing.
  The SVG writer reads it back off `SceneNode.origin`: a drawn box loses the solid
  boundary of an observation, takes the `declared` colour the manual layer mints its
  edges in, and carries a `hand-added` pill in its top-right corner.
- **`promote()`** is what happens when an agent finally observes the drawn thing: it
  re-asserts the drawn node's decorations against the observed id and tombstones the
  drawn ones. Inspect `planPromotions()` before `applyPromotions()` writes anything.
- **`diffManual()`** compares two logs as `asserted` / `revised` / `withdrawn` —
  deliberately unlike `diffSnapshots`, because what changed is an intent, not an estate.

**No CRDT, on purpose.** Yjs, loro-crdt and automerge are all MIT, all would work, and
all three were rejected: roughly a megabyte of WASM and a second data model for a
conflict rate near zero, on what is a single-writer product feature. What a CRDT would
genuinely add over last-write-wins is the movable-tree guarantee, and the engine already
has it — `graph/containment.ts` derives the parent tree and cuts every cycle at its
smallest id, deterministically, so two peers that see the same winning ops derive the
same forest.

### `./blueprint` — a document a human authored

`cloudmap.blueprint/v1` is self-contained: `resources`, `relationships`, `geometry`,
`annotations`, plus `name`, `slug`, `version`, an optional `theme` / `projection` /
`assumptions`, and an `id` that is `sha256Hex(canonicalJson(doc))` over everything but
itself. `Resource` and `Relationship` are the **model** schemas, reused verbatim.

```ts
import { addNode, moveNode, seedBlueprint, stampBlueprintId, validateBlueprint } from '@mihari/cloudmap/blueprint';

const doc = await seedBlueprint({ from: 'snapshot', name: 'Payments rebuild', source: { resources, relationships }, positions });
const saved = await stampBlueprintId(moveNode(addNode(doc, resource, { x: 0, y: 0, w: 160, h: 80 }), resource.id, { x: 40, y: 0 }));
validateBlueprint(saved);
```

- **Geometry is total.** Every resource has a box, and `validateBlueprint()` states the
  rule a per-field schema cannot: a document with a resource and no box is invalid, not
  half-laid-out. `addNode()` takes the resource and its box together, so geometry cannot
  go partial through an op either.
- **ELK runs once, at seed time, and never again** unless the user explicitly asks to
  auto-arrange. There is nothing left for a layout pass to compute, and running one
  anyway would move boxes a human placed on purpose.
- **Eleven pure ops**, document → document, never mutating: `addNode`, `removeNode`,
  `renameNode`, `moveNode`, `resizeNode`, `reparentNode`, `addEdge`, `removeEdge`,
  `addAnnotation`, `editAnnotation`, `removeAnnotation`. Each returns the next `version`.
- **One new shape: `Annotation`** — `note`, `frame` or `arrow`. A scene carries resources
  and edges, and an annotation is neither, so annotations are not drawn by the renderers.
- **Identity is content.** `stampBlueprintId()` saves a revision; `verifyBlueprintId()`
  says whether the `id` is still the hash of the content, which is how a draft is told
  from a saved revision.
- **Capped at `MAX_BLUEPRINT_RESOURCES` = 2 000.** Past that the artefact is not an
  authored design but an undiscovered estate, and saying that one thing is far more
  useful than two thousand schema issues.
- **Zero new code downstream.** Containment, the resource index, the filter grammar,
  Group By, layout, the SVG writer, the icon chain and the type registry all accept a
  blueprint as they are, because every one of them is typed on `Resource` and a drawn
  resource *is* a `Resource`. `interop.test.ts` pushes one document through all eight.
- **Every export says what it is.** `renderSvg(scene, { blueprint: true })` burns
  `Blueprint — not observed infrastructure` into a corner on its own plate, and PNG
  rasterises that same SVG. An export leaves the product with no banner, no route and no
  chrome around it, so the mark has to be in the document itself — otherwise a drawing
  shown in a review is indistinguishable from the estate.

The JSON Schema is published at `@mihari/cloudmap/schema/blueprint.v1.json`. Both layers
are reachable with no account and no editor: see the `blueprint` and `manual` commands of
[the command line](../cli/README.md).

## Export formats

Every writer is a pure function of a `SceneGraph` and is reachable through the
`Exporter` registry (`exportScene(format, scene, options)`, `listExporters()`); each
output is byte-stable for equal inputs, carries no timestamp unless
`deterministic: false` is passed, and treats every label as hostile host input.

| Format | Function | Media type | Notes |
|---|---|---|---|
| `svg` | `renderSvg` | `image/svg+xml` | canonical; nested `<g role="group">`, `var(--cm-*)` tokens with literal fallbacks, no script, no `foreignObject` |
| `png` | `renderPng` | `image/png` | optional `@resvg/resvg-js`; `isPngAvailable()` says whether this install can write it |
| `json` | `renderJson` | `application/json` | `cloudmap.scene/v1`, keys sorted, arrays in id order |
| `drawio` | `renderDrawio` | `application/vnd.jgraph.mxfile` | uncompressed mxfile, opens in diagrams.net; one `<object>` per node carrying `cmKind` / `cmDepth` / `cmStatus` under "Edit Data"; geometry is parent-relative; shapes from the built-in `aws4` / `azure2` / `gcp2` / `kubernetes` stencil libraries chosen by `providerOf(node)` or the icon-ref prefix, Tier-1 glyph inlined as a `data:` image otherwise; no colour of ours; validated against `fixtures/drawio/mxfile.xsd`, the vendored `jgraph/drawio-mcp` `shared/mxfile.xsd` (Apache-2.0) |
| `d2` | `renderD2` | `text/plain` | nested containers, edges by full dotted path, kind shapes (`cylinder`, `queue`, …), `style.stroke-dash` for non-authoritative edges, optional `iconUrlOf(node)` |
| `mermaid` | `renderMermaid` | `text/plain` | `architecture-beta`: `group` per container, `service` per leaf, built-in icons only (`cloud`, `database`, `disk`, `internet`, `server`), labels in the grammar's quoted form `["…"]` (the bare form is `[\w ]+` only — `eu-west-1` would not parse) with delimiters, quotes and markup written as `#NN;` entity codes; a group edge end is anchored on a member service with `{group}` (Mermaid reaches a group only through a node inside it) and an edge between nested containers is not drawn; checked against mermaid 11.15 |

Identifiers in D2 and Mermaid derive from engine ids (`[a-z0-9]` only, unique, never
a keyword of the grammar); labels are quoted (D2) or bracketed (Mermaid) with the
grammar's escapes, so no host string ever becomes a key, a shape or a style.

## Overlays

A host paints what it knows about a resource on top of the scene through
`viewer.setOverlay(kind, cells)`, where `cells` is a `Record<resourceId, OverlayCell>`
(`badges`, `status`, `pins`, `arcs`, `facts`). Overlays never touch layout: every mark is
drawn from the geometry the node already has, in the `<g data-layer="overlay">` the
serializer leaves at the end of the scene, and swapping overlays moves nothing.

- **Badges** are pills packed right-to-left above the node; **pins** are dots with a
  short label; **arcs** are curves from the node to another resource (`{ to, kind, weight?,
  source?, confidence? }`), one per drawing of the target.
- Every painted element has a stable DOM id — `cm-ov-<kind>-<resource>-<drawing>`,
  `…-pin-<i>`, `…-arc-<i>-<j>` — so a test or a deep link can find it.
- `source` and `confidence` travel into `data-source` / `data-confidence` (and an arc's
  `<title>`), so an inspector can explain where a mark comes from.
- Labels go through `sanitizeLabel` and `textContent`; `href` is applied only for a
  same-origin path or a fragment. The viewer never evaluates a host string.

`viewer.attachMinimap(container, { width, height })` mounts a minimap that draws the
scene through `<use href="#scene">` (no second render) with a viewport rectangle that
follows the zoom transform; clicking it centres the view on that point.

## Requirements and budgets

- **Node `>=22.13`.** WebCrypto `Ed25519` — the only signing primitive the protocol uses
  — is experimental before that release.
- **Browsers:** `./view` and `./render` weigh **91 kB gzip together**, Tier-1 sprite
  included, against a 120 kB budget enforced by `size-limit` in CI. `elkjs` is never in
  that figure: the worker chunk loads it lazily. Numbers and method: [docs/perf.md](../../docs/perf.md).
- **No outbound call from the engine.** What the packages built on top of it talk to is
  enumerated in [docs/egress.md](../../docs/egress.md).

## Licences of the runtime dependencies

MIT for this package; the artwork and tables bundled with it keep their own licence,
listed below. Every dependency's SPDX id below is read from the installed
package, not from a table someone typed; CI re-checks it with `license-checker-rseidelsohn`
against an allowlist of `Apache-2.0`, `MIT`, `ISC`, the BSD family, `0BSD`, `Unlicense`,
`CC0-1.0` and `Python-2.0`, plus exactly two named exceptions.

| Dependency | Version | SPDX | Where |
|---|---|---|---|
| `zod` | 4.5.4 | MIT | model schemas, JSON Schema generation |
| `jsondiffpatch` | 0.7.6 | MIT | `diffSnapshots` attribute deltas (bundled into the CJS build) |
| `elkjs` | 0.12.0 | **EPL-2.0** OR GPL-3.0-or-later (EPL branch used) | layout — *exception 1*, unmodified, replaceable by the dagre engine |
| `potpack` | 2.1.0 | ISC | leaf packing helper (bundled into the CJS build) |
| `d3-zoom` | 3.0.0 | ISC | viewer pan / zoom |
| `d3-selection` | 3.0.0 | ISC | viewer DOM selection |
| `web-worker` | 1.5.0 | Apache-2.0 | `worker_threads` shim so one worker entry serves Node and browsers |
| `@opentelemetry/semantic-conventions` | 1.43.0 | Apache-2.0 | `ATTR_*` constants for entity linking |

Optional dependencies — the feature degrades, nothing throws at import:

| Dependency | Version | SPDX | Absent means |
|---|---|---|---|
| `@resvg/resvg-js` | 2.6.2 | **MPL-2.0** — *exception 2*, unmodified | PNG export reports unavailable; SVG and JSON still work |
| `@dagrejs/dagre` | 3.1.1 | MIT | the zero-EPL layout engine (`CLOUDMAP_LAYOUT_ENGINE=dagre`) is unavailable |

`@aws-icons/svg` is declared as an **optional peer dependency** and is never installed by
default (a CI check asserts a fresh install pulls no vendor artwork): AWS architecture
icons are licensed by AWS, not by this project, so the host opts in and serves them.

Bundled artwork and tables — the Kubernetes community icons and Carbon glyphs (Apache-2.0),
the Lucide glyphs (ISC), the AWS resource types (Apache-2.0), the inframap rules (MIT) —
keep their notices in
[NOTICE](../../NOTICE) and [THIRD_PARTY_LICENSES.md](../../THIRD_PARTY_LICENSES.md).

## Documentation

[Model](../../docs/model.md) · [Filter grammar](../../docs/filter-grammar.md) ·
[Wire protocol](../../docs/protocol/snapshot-v1.md) · [Performance](../../docs/perf.md) ·
[Egress](../../docs/egress.md) · [Command line](../cli/README.md)
