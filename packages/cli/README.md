# @mihari/cloudmap-cli

Command line for [`@mihari/cloudmap`](https://github.com/mihari-inc/cloudmap): import
infrastructure-as-code state, validate, diff, lay out, render, serve and push cloud
topology snapshots.

```sh
npx @mihari/cloudmap-cli --help
```

> **Do not run `npx cloudmap`.** That name resolves to an unrelated third-party
> package on npm. Only `npx @mihari/cloudmap-cli …` is documented and supported.

> This project is not affiliated with, endorsed by, or connected to Amazon Web
> Services, and it is unrelated to the AWS service named Cloud Map.

## Quick start

Turn a Terraform plan into a diagram, with no credential and no network call:

```sh
terraform show -json plan.tfplan > plan.json
npx @mihari/cloudmap-cli import tf --plan plan.json --format svg -o map.svg
```

`--format svg|png` lays the imported snapshot out and renders it with the default
view. Keep the snapshot instead when you want the render options:

```sh
npx @mihari/cloudmap-cli import tf --plan plan.json -o graph.json
npx @mihari/cloudmap-cli render graph.json --format svg --group-by account,vpc -o map.svg
```

Read a state file and browse it locally:

```sh
npx @mihari/cloudmap-cli import tf --state terraform.tfstate -o graph.json
npx @mihari/cloudmap-cli serve graph.json
```

Terraform is not the only input format. A CloudFormation or SAM template, a
`cdk synth` output directory and a Pulumi stack export read the same way, into
the same snapshot:

```sh
npx @mihari/cloudmap-cli import cfn --template template.yaml -o graph.json
npx @mihari/cloudmap-cli import cdk --assembly cdk.out -o graph.json
npx @mihari/cloudmap-cli import pulumi --export export.json -o graph.json
```

### Reading raw `.tf` files — last resort, and never a snapshot

For the same Terraform estate there are three things to read, and they are not
equal:

1. **`terraform show -json <planfile>` — recommended.** Terraform resolved the
   variables, expanded `count` and `for_each` and followed the modules.
2. **`terraform.tfstate`** (or `terraform show -json` of state) — resolved too,
   but it describes what Terraform believes already exists, which may be stale.
3. **Raw `.tf` source — last, and the weakest.** Nothing is resolved: `count`,
   `for_each`, variables, locals, data sources and modules are still
   expressions, so the *set* of resources the files describe is genuinely
   unknown until Terraform runs.

Because of (3), `import hcl` writes a **blueprint** — an authored
`cloudmap.blueprint/v1` document — and never a snapshot. A snapshot asserts
"this exists"; source code can only support "someone wrote this down". The
`--blueprint` flag is required so that the artefact being produced is stated,
not inferred:

```sh
npx @mihari/cloudmap-cli import hcl --dir ./infra --blueprint --name "Prod network" -o design.json
```

Every `count` or `for_each` block becomes **one** node plus a recorded
assumption naming the expression; it is never expanded into `web[0]`, `web[1]`,
… because those identities would be invented. Module calls and `data` blocks are
recorded the same way instead of being silently dropped.

The language itself is parsed **out of process** by
[`hcl2json`](https://github.com/tmccombs/hcl2json) (MIT), declared in
`tools.manifest.json`. This CLI never downloads a binary: install it yourself,
put it on `PATH` (or point `CLOUDMAP_HCL2JSON` at it), and run `cloudmap doctor`
to see whether this build can verify it. While the manifest pins no sha256 for
your platform the tool is reported as **unverified** and refused, unless you
pass `--allow-unverified-tool` to accept running it anyway.

## Commands

| Command | What it does |
|---|---|
| `import tf --state\|--show\|--plan <file> [--format json\|svg\|png] [-o graph.json]` | Reads a raw `terraform.tfstate` (format version 4), `terraform show -json` state, or a `terraform show -json <planfile>` plan, and writes a `declared` snapshot. `--format svg\|png` renders it instead, in one step. Plan verbs are summarised on stderr and never stored in the snapshot. |
| `import cfn --template <file> [--format json\|svg\|png] [-o graph.json]` | Reads a CloudFormation or SAM template, YAML (short-form intrinsics included) or JSON, and writes a `declared` snapshot. `Ref`, `Fn::GetAtt`, `Fn::Sub` and `DependsOn` become the placement and the edges; `AWS::Serverless::*` types are placed through the SAM alias table. Nothing is deployed at template time, so the logical id is the identity. |
| `import cdk --assembly <dir> [--format json\|svg\|png] [-o graph.json]` | Reads a `cdk synth` output directory: `manifest.json` is validated with `@aws-cdk/cloud-assembly-schema`, then every stack template goes through the CloudFormation reader. Logical ids are prefixed with the stack artifact id, and the artifact environment supplies the account and region. |
| `import pulumi --export <file> [--format json\|svg\|png] [-o graph.json]` | Reads a `pulumi stack export` (`DeploymentV3`). `dependencies` and `propertyDependencies` become the edges, and `additionalSecretOutputs` are stripped before anything else reads them. **An export produced with `--show-secrets` is refused outright**: such a file holds decrypted secrets in the clear, and importing part of it would suggest sharing it was fine. |
| `import hcl --dir <dir> --blueprint --name <name> [--slug <slug>] [--grid] [--allow-unverified-tool] [-o design.json]` | Reads the raw `.tf` files of one Terraform module through an out-of-process `hcl2json` and writes a **blueprint**, never a snapshot: raw source resolves nothing, so it cannot say what exists (see above). One node per block, `count`/`for_each`/`module`/`data` recorded as assumptions rather than expanded. Refuses an `hcl2json` that `tools.manifest.json` cannot verify unless `--allow-unverified-tool` is passed, and refuses a mismatched digest whatever the flags say. |
| `validate <file>` | Checks a document against the `cloudmap.snapshot/v1` schema and prints the failing paths. |
| `diff <a> <b> [--format text\|md\|json]` | Compares two snapshots: added, removed and changed resources with a per-resource delta, plus relationship changes. |
| `layout <file> [--filter <expr>] [--group-by <k,k>] [-o scene.json]` | Lays a snapshot out and writes a `cloudmap.scene/v1` scene graph. `--filter` and `--group-by` are the view it is laid out with; a file that is already a scene is passed through and the two flags are reported as not applied. |
| `render <file> --format svg\|png\|json\|drawio\|d2\|mermaid [--filter <expr>] [--group-by <k,k>] [-o out]` | Renders a snapshot (laid out on the fly) or a scene. `drawio`, `d2` and `mermaid` write the diagrams.net mxfile, the D2 source and the Mermaid `architecture-beta` source of the same scene. `png` needs `-o`. |
| `serve <file> [--port <n>] [--static]` | Serves an interactive viewer **on 127.0.0.1 only**: drag to pan, scroll to zoom, hover and click a resource, search-and-dim, and — when the input is a snapshot — Group By, which posts to a loopback `/relayout` this same process answers. The scene is laid out before it is served, so the page needs no layout engine and makes no request off this machine — the SVG is inlined and the library's `./view` modules are served from the same process. `--static` serves the older script-free page instead (see below). `--port 0` takes a free port; a busy port is reported and exits `1`. |
| `blueprint new\|seed\|validate\|render\|diff [--name <name>] [--from <kind> --in <file>] [--grid] [--format <f>] [-o out]` | Creates, seeds, checks, draws and compares a `cloudmap.blueprint/v1` document — a design a human authored, with its own geometry. Reads and writes local files only; no account, no credential, no editor. |
| `manual apply <snapshot> --ops <log>` / `manual inspect <log> --op <opId> [--snapshot <file>]` | Folds an append-only manual op log onto an observed snapshot and prints the composed **view**, or explains one op: what it asserts, which slot it owns, whether it still applies, and what it changes. |
| `discover k8s\|aws\|azure\|gcp [-o graph.json] [--push] [--scope self\|account\|<cai-scope>] [--regions <a,b>] [--subscriptions <a,b>]` | One discovery pass through the matching optional provider package, loaded on demand. The package is not a dependency of this CLI: asking for one that is not installed prints the line that installs it. No credential is passed — the adapter uses the ambient chain of this process — and the start-up self-check runs before the first inventory call. Exits `2` whenever a coverage row is not `ok`, `--push` or not. |
| `agent [--source k8s\|aws\|azure\|gcp\|file] [--once] [--rotate-key] [--interval <min>]` | Keeps discovering and pushing until stopped, on the interval the server returns in its `202`. An estate whose content hash has not moved sends a heartbeat instead of a snapshot, so an unchanged estate writes nothing. Survives a restart with no state but its key. |
| `push <file> [--url <ingest url> \| --context <name>] [--kind live\|declared] [--ref <sha>] [--seq <n>] [--key-env <var> \| --key-file <path>]` | Sends a snapshot: a signed `hello`, then gzipped, signed chunks. The snapshot is scrubbed again here before anything is signed, so a hand-edited file cannot carry a secret onto the wire. |
| `keygen [--ci] [--rotate --scope-id <externalId>]` | Generates an Ed25519 agent key pair and prints its fingerprint. `--ci` also prints one `CLOUDMAP_AGENT_KEY=<base64 seed>` line for a masked CI variable. `--rotate` replaces a key the server has already pinned: one message signed with the old **and** the new key, no human in the loop. |
| `policy aws\|azure\|gcp\|k8s [--format json\|yaml]` | Prints the least-privilege read policy the engine ships as data. Works with no provider package installed. Each provider's own serialisation is the default (`json` for AWS and Azure, `yaml` for Google Cloud and Kubernetes); the Kubernetes one is also written as `json`, and any other pair exits non-zero naming the serialisation to ask for. |
| `price <snapshot> [--cache <file>] [--currency EUR\|USD] [--format text\|json] [--usage <file>]` / `price sync <snapshot> [--cache <file>]` | Estimates the **list price** of the components an inventory can actually know, from a local JSON cache — no request leaves the machine. Every figure carries its confidence (`live`, `static`, `usage`, `free`); a component that depends on usage prints `depends on usage` and its editable default instead of a number, and never joins the total; components that could not be priced are counted out loud. The assumptions (730 h/month, on-demand, Linux, list price, no committed-use or savings-plan discount, no tax) are part of the document. `sync` refreshes the cache for the products of that snapshot through the optional `@aws-sdk/client-pricing`. This is not a bill. |
| `posture --provider aws\|azure\|gcp\|kubernetes [--source prowler\|kubescape] [--from <file>] [--snapshot graph.json] [--out findings.json] [--allow-unverified-tool]` | Runs a posture scanner **here, in your estate, under your identity**, and maps its OCSF onto the findings the product already has. cloudmap writes no scanner: Prowler (Apache-2.0) is the scanner, Kubescape the optional second one. The binary is yours to install — it is found on `PATH` (or where `CLOUDMAP_PROWLER` / `CLOUDMAP_KUBESCAPE` point), verified against `tools.manifest.json`, and refused when this build cannot verify it unless you pass `--allow-unverified-tool`. Nothing is ever downloaded. `--snapshot` resolves each finding onto the resource id the map already draws; `--from` maps a document you already have and runs nothing. |
| `icons fetch aws\|azure\|gcp --accept-terms [--from <file>] [--url <href>] [--sha256 <hex>]` / `icons list` / `icons attribution [--format text\|json]` | Brings a vendor icon set onto **this** machine, under that vendor's own terms. Refuses without `--accept-terms`, verifies every byte against the sha256 `icons.manifest.json` pins (or `--sha256`) and exits `3` on a mismatch, naming the file and both digests. No artwork ships with cloudmap. |
| `doctor` | Reports the Node version, the optional binaries of `tools.manifest.json` and the optional packages. Never fails for a missing optional. |

Run `npx @mihari/cloudmap-cli <command> --help` for the flags of one command, and
`npx @mihari/cloudmap-cli --version` for the version you run.

### The local viewer

`serve` is interactive by default. It renders the scene to SVG, inlines it in the page,
and serves the built `./view` and `./render` module closure of the installed
`@mihari/cloudmap` from routes under `/_cloudmap/`; one `<script type="module">` mounts
the viewer on that inline SVG. Every response carries `Content-Security-Policy: default-src 'none'; script-src 'self';
style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri
'none'; frame-ancestors 'none'; object-src 'none'` alongside `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`: nothing but those
routes can execute, and nothing but this origin can be reached.

| Route | What it serves |
|---|---|
| `/` | The page, with the scene inlined as SVG. |
| `/scene.json` | The `cloudmap.scene/v1` document the page draws. |
| `POST /relayout` | `{"groupBy": "<key>" \| null}` in, the regrouped `cloudmap.scene/v1` document out. Only when the input was a snapshot. |
| `/_cloudmap/*` | The viewer's JavaScript modules, read from the installed package at start-up. |

**Group By needs the snapshot, so it is offered only for one.** It is the one viewer
feature that needs a fresh layout rather than a repaint. When the served file is a
`cloudmap.snapshot/v1` snapshot, this process still holds its resources: the control is
drawn, the page posts the requested key to `POST /relayout`, `layout()` runs here — never
in the browser — and the page swaps in the scene that comes back. When it is an
already-laid-out `cloudmap.scene/v1` scene there is nothing left to regroup: the control
is not drawn and the route answers `409` naming `E_VIEW_RELAYOUT_UNAVAILABLE`. Use
`layout --group-by` or `render --group-by` for that input. Everything else the viewer
offers — pan, zoom, fit, reset, hover, select, search-and-dim — is wired up for both.

**What actually goes over the wire.** The served closure is the engine's `./view` and
`./render` dist files *plus every ESM dependency they still import* — `zod` stays
external in the dist and is served from its own untranspiled ESM tree, file by file. On
the `aws-small` fixture that is **248 modules, 1.59 MB unminified (≈ 264 kB gzip
combined, ≈ 344 kB as separate gzipped responses)**, not the 94.8 kB gzip that
`.size-limit.mjs` measures for the `./view` + `./render` dist pair alone. `serve` prints
the module count when it starts; treat that line, not the package's dist size, as the
size of the page.

**`serve` is not a scrub boundary.** `cloudmap import` scrubs, once, when a snapshot is
first written to disk; `layout`, `render` and `serve` all trust the file they are handed.
`serve` is the one that turns that file into a live listener, so serve documents produced
by `cloudmap import` (or by an agent push) — never a raw provider export converted by
some other tool. Anything a scrub would have removed is otherwise rendered into the page
and into `/scene.json`, reachable by any process on this machine that can reach
`127.0.0.1`.

`--static` serves the byte-self-contained document instead: the SVG inline, no script
tag at all, `/_cloudmap/*` unmapped and `POST /relayout` answering `409`. Use it when the page has to be provably free of
JavaScript; it is a picture, with no pan, zoom or search.

## Drawings: `blueprint` and `manual`

**A map is an observation; a blueprint is an assertion.** Every box on a map was computed
from what an agent saw. These two commands are how a *human* says something instead —
`blueprint` for a design with no estate underneath it, `manual` for annotations beside an
estate that exists. The editor that produces both is the paid half of the product; the
documents are open, so every operation that makes them meaningful is here, in the
open-source CLI, with no credential, no network call and no server in it.

The boundary is one-way, and there is nothing to configure about it. `blueprint seed`
reads an observation and writes a design; **nothing goes back the other way**.
`seededFrom` is free text, not a link, nothing re-reads it, and a design whose source has
since changed is not stale. `manual apply` prints a *view*, never a snapshot — giving the
fold a snapshot's shape is exactly how a drawn label would end up in a content hash, a
signature or a resource-change history.

### `blueprint new` — a design that starts from nothing

```sh
npx @mihari/cloudmap-cli blueprint new --name payments-rebuild -o canvas.json
npx @mihari/cloudmap-cli blueprint validate canvas.json
```

`new` writes an empty document: a name, a slug derived from it, `version` 1 and no
resources. `--slug` overrides the derived slug and `--theme dark|light` records the canvas
theme. `validate` checks `cloudmap.blueprint/v1` and prints the failing paths, exits `3`
when it does not hold, and warns — without failing — when the `id` is not the hash of the
content, which is how a draft is told from a saved revision.

### `blueprint seed` — the one-way door in

```sh
npx @mihari/cloudmap-cli blueprint seed --from snapshot --in graph.json --name payments-today -o today-design.json
npx @mihari/cloudmap-cli blueprint seed --from tfstate --in terraform.tfstate --name payments-declared --grid -o declared-design.json
```

`--from snapshot|tfstate|tf-plan|hcl` says what to read and `--in <file>` says where from;
`--ref <text>` records what the author started from, which a snapshot or a state file
supplies on its own when the flag is absent. The layout engine runs **once, here**, so the
design opens with its boxes already placed; `--grid` skips even that pass and stores the
deterministic grid instead. `--from hcl` takes
`{"resources": [...], "relationships": [...]}` produced by your own reader — this engine
ships no HCL parser and will not pretend to.

A blank document is seeded from nothing, so `--from blank` is refused and names `new`
instead. Past 2 000 resources the artefact is an undiscovered estate rather than a
design, and `validate` says so instead of printing two thousand schema issues.

### `blueprint render` — drawn where the author put it

```sh
npx @mihari/cloudmap-cli blueprint render today-design.json --format svg -o design.svg
```

No layout pass runs: a blueprint's geometry is total, so the writer reads the boxes the
author placed. Every node comes out marked as drawn — dashed boundary, `hand-added` pill
— and the document carries `Blueprint — not observed infrastructure` in a corner, because
an export leaves the product with no chrome around it and a drawing shown in a review
must not be mistakable for the estate. Annotations (`note`, `frame`, `arrow`) are
reported on stderr and not drawn: a scene carries resources and edges, and an annotation
is neither.

### `blueprint diff` — two revisions of one design

```sh
npx @mihari/cloudmap-cli blueprint seed --from snapshot --in graph.json --name payments-today --grid -o gridded-design.json
npx @mihari/cloudmap-cli blueprint diff gridded-design.json today-design.json --format md
```

Set arithmetic over two documents — added, removed and changed resources, **moved** and
**resized** boxes, added and removed edges, and the three annotation counts — as `text`
(default), `md` for a review comment, or `json`. Every list is sorted by id, so two runs
on the same pair write the same bytes. The pair above is the same observation seeded
twice, once gridded and once laid out, which is why it reports eleven moves and no
resource change. Handed a snapshot instead of a design it exits `3` and says which
command reads an observation.

### `manual apply` — the fold, printed

```sh
npx @mihari/cloudmap-cli manual apply graph.json --ops ops.json
npx @mihari/cloudmap-cli manual apply graph.json --ops ops.json --format json -o view.json
```

`--ops` is an append-only log: a JSON array of ops, in any order. The command reconciles
it last-write-wins per slot, folds the winners onto the observed resources and prints
what an operator currently believes drawn over what an agent observed — counts first,
then one line per node and per edge, with the origin (`observed` / `drawn`), the fields
the operator owns, pins, notes, cost assumptions and hidden rows. `--format json` writes
the same view with the observation behind each node left out, so the output cannot be
mistaken for a snapshot.

An op naming a field outside the closed allowlist — `label`, `parentId`, `hidden`,
`pin`, `note`, `costAssumption` — does not parse, and the row is reported with exit `3`
rather than quietly ignored. A log ships with this repository at
`fixtures/manual/aws-small.ops.json`, folded onto `fixtures/snapshots/aws-small.json`.

### `manual inspect` — one assertion, explained

```sh
npx @mihari/cloudmap-cli manual inspect ops.json --op rename-orders --snapshot graph.json
```

```
op       node.rename (version 2, 2 revision(s) of it in this log)
opId     rename-orders
slot     node|opg2gf7z5ucez3b7ap4qsycusx|label
field    label
asserts  "orders - migrating to Aurora"
actor    ana
status   applies — the winning revision of its slot
effect   label: "orders" -> "orders - migrating to Aurora"
```

`--op <opId>` names the assertion, not the row: a revision keeps the `opId` and raises the
`version`, so `inspect` reports the winning revision and how many exist. `status` is one
of three — `applies`, `shadowed` (another op owns the slot, and it is named), or
`withdrawn` (the assertion was taken back, and the row is kept so no older revision can
win). `--snapshot <file>` is what turns the explanation into an effect: without it the
command says what the op asserts, with it what it changes. `--format json` writes the
same fields for a host to render.

### `price` — estimated list price, and what it refuses to guess

```sh
npx @mihari/cloudmap-cli price graph.json --cache prices.json
npx @mihari/cloudmap-cli price graph.json --cache prices.json --format json -o price.json
```

```
Estimated list price — 4 of 11 resources have a cost model in this build

i-0f1e2d3c4b5a69788 (instance, eu-west-1)           ≈ €33.29/mo (list)
  Instance usage                        730 Hrs x €0.0456/Hrs   ≈ €33.29/mo (list)  [static]
  Data transfer out to the internet     100 GB x €0.09/GB       depends on usage    [usage, editable default]

Total                                               ≈ €234.48/mo (list)
  4 components depend on usage and are NOT in this total
  7 resources have no cost model in this build

Assumptions: 730 hours per month; on-demand purchase option; Linux operating system; …
```

A cloud bill depends on usage no inventory can see — the gigabytes that left a NAT
gateway, the requests an ALB served, the GB-seconds a function burned. So this command
does not estimate a bill: it estimates the list price of the parts that *are* knowable,
and every part says which. A `usage` component prints `depends on usage` next to the
default an operator can edit, and contributes **nothing** to the total; a component with
no price row is counted as unpriced rather than dropped. `--usage <file>` is that edit as
a file — a JSON object of component id to quantity — which promotes those components to
an assumed (`static`) figure that then does count.

`price` reads the cache and nothing else, so it is deterministic and works offline.
`price sync <snapshot>` is the one command that can reach a vendor: it works out which
products *this* estate needs, fetches only those through the optional
`@aws-sdk/client-pricing`, and merges them into the JSON cache. The cache is plain JSON
on purpose — a SQLite cache would put a native build in the install path of everyone who
runs this CLI, for a file of a few hundred rows.

## Cloud posture, and where the scanner runs

`posture` is the one command that drives a third-party SCANNER rather than a parser, and
the rule it exists to express is a single sentence: **the scanner runs where the estate
is, never in Mihari.** Prowler reads your cloud with your credentials, on your machine or
in your CI, exactly as `discover` does; cloudmap reads the OCSF it wrote and maps it onto
the findings the product already has. There is no new kind of finding and no new table —
a mapped row is the row `POST /v1/security/agent` already takes, so it inherits the
triage, ownership, history and resolution that exist for every other finding.

```sh
npx @mihari/cloudmap-cli posture --provider aws --snapshot graph.json --out posture.json
npx @mihari/cloudmap-cli posture --provider kubernetes --source kubescape --snapshot cluster.json
npx @mihari/cloudmap-cli posture --provider aws --from prowler-out.ocsf.json --snapshot graph.json
```

Three properties are worth knowing before you run it:

- **Nothing is downloaded.** The binary is yours to install and yours to trust. It is
  located, hashed against `tools.manifest.json` and only then executed. Both scanners ship
  UNPINNED (no sha256 yet), so today every run needs `--allow-unverified-tool`, which
  names exactly what you are accepting. A digest that is pinned and does not match is
  refused whatever flags you pass.
- **A finding is stable across scans.** Its key is `sha1(<scanner check id>|<resourceKey>)`
  — built only from things that do not move between two runs, never from the timestamped
  uid a scanner stamps on each finding. The same problem seen twice is one finding with a
  history; a different problem on the same resource is a different finding.
- **A finding lands on a box.** With `--snapshot`, `resourceKey` is resolved to the engine
  resource id the map already draws (through the ARN, the provider id, any aka, or
  `<type>|<namespace/name>` for Kubernetes). An ambiguous name resolves to nothing rather
  than to the wrong resource, and an unresolved finding keeps its provider-native id and is
  marked `resolved: false` — it is still a finding, it just sits beside the map.

## Live discovery and the agent

`discover` and `agent` are the only commands that read a live estate, and they read it
through an **optional** provider package — `@mihari/cloudmap-k8s`,
`@mihari/cloudmap-aws`, `@mihari/cloudmap-azure` or `@mihari/cloudmap-gcp`. None is a
dependency of this CLI: an installation that only imports Terraform state carries
neither the Kubernetes client nor twenty AWS SDK clients. `cloudmap doctor` lists the
four and says which ones this installation has. Install the one you need next to the
CLI:

```sh
npm i @mihari/cloudmap-aws
```

```sh
npx @mihari/cloudmap-cli discover aws --scope account --regions eu-west-1,eu-central-1 -o graph.json
npx @mihari/cloudmap-cli discover azure --subscriptions 0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d -o graph.json
npx @mihari/cloudmap-cli discover gcp --scope organizations/700100200300 -o graph.json
npx @mihari/cloudmap-cli agent --source k8s --url https://example.invalid/v1/ingest/cloudmap
```

Each provider takes the input its API requires and nothing more. Resource Graph queries
an explicit subscription list, so `discover azure` needs `--subscriptions`; Cloud Asset
Inventory reads one scope, so `discover gcp` needs `--scope organizations/<id>`,
`folders/<id>` or `projects/<id>`. Both fall back to the variables the deploy modules
export — `$CLOUDMAP_AZURE_SUBSCRIPTIONS` and `$CLOUDMAP_SCOPE` — because a Container
Apps job and a Cloud Run job configure the agent through the environment and have no
command line to pass flags on.

Azure authenticates through `@azure/identity`, an optional peer the Azure package loads
at run time (`npm i @azure/identity`); on Container Apps its default chain picks up the
user-assigned managed identity the deploy module creates. Google Cloud authenticates
through Application Default Credentials, which on Cloud Run is the job's service account.

Nothing accepts a cloud credential. The adapter uses whatever the process already has —
an instance profile, IRSA, a kubeconfig, a local profile — which is why the agent runs
where the credentials already are and Mihari never holds any.

**The self-check runs first.** Before the first inventory call the agent asks the cloud
what this identity may do (`SelfSubjectRulesReview`, `iam:SimulatePrincipalPolicy`) and
**refuses to start** — exit `4` — when the answer shows permissions an inventory agent
does not need: any write verb on Kubernetes beyond `get/update/patch` on its own key
Secret, any allowed write or data-plane read on AWS. `--i-accept-excess-permissions`
overrides it and records the excess in `coverage[]`, which travels with the snapshot, so
the map says what the agent's credentials were. On AWS the check simulates each action
against the resource `*`, which sees **broad grants only** — a grant scoped to one
bucket or one role is invisible to it — and the printed line says exactly that: it is a
guard-rail, not an audit. Against AWS the agent also refuses to start when the provider
cannot be asked at all, as it does under `--scope account`. **Azure and Google Cloud
have no such call**: neither Resource Graph nor Cloud Asset Inventory answers "what may
this credential do", so the check is reported `unavailable` and lands on the map as a
coverage row, and it never refuses — refusing what no API can answer would leave both
providers unable to run at all. Grant them the least-privilege roles `cloudmap policy
azure` and `cloudmap policy gcp` print.

**The cross-account ExternalId is never a command-line value.** `--role-arn` names the
role to assume; the ExternalId comes from `$CLOUDMAP_EXTERNAL_ID`, `--external-id-file
<path>` or `--external-id-stdin`. The CLI passes the *source* to the provider package
and never reads the value itself, so it cannot reach a log line, a crash dump or `ps`.

**Back-pressure is the server's.** The `202` configuration carries the interval, the
resource cap and the scope status. The agent waits what it is told; it truncates to
`maxResources` (lowest resource ids first, recorded as a `truncated` coverage row)
instead of making the server refuse the push; and while its scope is `pending` it says
hello again every minute without discovering anything — an unapproved agent never burns a
cloud API budget. The hello that finds the scope approved is followed at once by a
discovery and a push: the interval spaces one push from the next, it does not delay the
first. A source rejected while its agent runs comes back for approval within that minute;
stop the agent, or revoke its token, to keep it out.

**What the server does not take is sent again.** A push or a heartbeat that cannot reach
the server, that it answers with `402`, `408`, `425`, `429` or `5xx`, or that it discards
for its `seq`, is sent again after 1 s, then 2 s, 4 s and so on, up to 15 minutes and
never longer than the server's interval. The agent sends the estate it already holds: it
discovers again only once that estate is as old as the interval. A spent daily byte
budget (`429 BYTE_BUDGET`) is the exception: it comes back over hours, so the next try is
an interval later.

**A refused key does not end the agent.** When the server answers that the scope is
pinned to another key (`409 AGENT_KEY_MISMATCH`), the agent first reads its key again
where it keeps it: if another process rotated it, the agent signs with the new one and
goes on. Otherwise it repeats what the server says, prints its own fingerprint and says
hello again every minute, discovering nothing until the key is taken: an owner or admin
arms that fingerprint, or rejects the source if it was never approved. A store that
cannot be read again does not end the agent either; it waits with the key it has.
Exiting would only hand the wait to a supervisor, which starts the agent again to
discover the whole estate and be refused again. A `hello` the server puts off (`429`,
`402`, `5xx`), or the `config` request that comes before the first one, is sent again
with a back-off, without discovering. And when the server
answers a push or a heartbeat that it does not know the agent (`403 HELLO_REQUIRED`),
hello is said again in the same cycle and the message sent once more, not an interval
later.

**A run that ends answers for its last cycle.** `agent --once` and `discover --push` exit
`5` when the server refused that cycle's message (key, quota, rate limit), and `1` when
the cycle failed or the server was down. A source still waiting for approval is not a
failure there: the exit code is the coverage's, `0` or `2`.

**It keeps no state but its key.** The sequence number is derived from the clock, so a
restart resumes with a strictly larger `seq`; the configuration comes back from the
server; and the key lives in `CLOUDMAP_AGENT_KEY` or in a `0600` file
(`--key-file`, default `~/.mihari/cloudmap-agent.key`) that the agent creates on first
start if it is missing.

In a pod there is no file that outlives a restart, so the key is kept in a Kubernetes
Secret instead: set `CLOUDMAP_KEY_SECRET` to the name of an existing Secret (and
`POD_NAMESPACE` to its namespace, else the pod's own is used). The agent reads `seed`
from it at every start and, the first time, writes `seed` and `fingerprint` into it —
only if it is still empty, so two agents that start together end with one key. It needs
`get` and `patch` on that one Secret and never creates one; the `mihari-collector` Helm
chart creates the Secret and the Role. If the Secret cannot be read or written the agent
stops with the reason: a key it could not keep is a key its next start would not have.

`--rotate-key` first asks the API server whether it may write the Secret (a dry run that
changes nothing), so a rotation the Secret would refuse is never sent, then writes the
new key there. An agent that is running holds the key it read at start: its next push
is refused, it reads the Secret again, and it goes on with the new key, without a
restart.

`CLOUDMAP_AGENT_KEY` still wins when it is set: the key is then the variable's, the
Secret is not used (the agent says so), and `--rotate-key` refuses, as it does for any
key that came from a variable.

### Running it as a service

`deploy/systemd/` holds a hardened unit and its installer (`install.sh`, run as root).
The unit reads `CLOUDMAP_TOKEN`, `CLOUDMAP_AGENT_KEY` and `CLOUDMAP_INGEST_URL` from
`/etc/cloudmap/agent.env` (`0600`, root-owned) and never names them on its `ExecStart`
line — a unit file is world-readable and `systemctl show` prints the command line. It
runs as an unprivileged `cloudmap` user with `ProtectSystem=strict`, an empty capability
set, and exactly one writable path: `/var/lib/cloudmap`, where the key lives.

### The Kubernetes agent image

`Dockerfile.agent`, at the root of this repository, builds the image the
`mihari-collector` Helm chart runs as its `cloudmap` container,
`ghcr.io/mihari-inc/cloudmap:<version of this package>`:

```sh
sh scripts/agent-image-build.sh                      # ghcr.io/mihari-inc/cloudmap:<version>
sh scripts/agent-image-test.sh ghcr.io/mihari-inc/cloudmap:<version>
```

It holds this CLI, the engine and the Kubernetes provider, with the production
dependencies the lockfile pins, and nothing else: no cloud provider package, no cloud
SDK, no shell. It runs as uid 65532 and writes nowhere but the volume mounted at
`/var/lib/cloudmap`. `agent-image-test.sh` runs the image the way the chart's pod does
— read-only root filesystem, every capability dropped, no privilege escalation — and
checks each of those. The first script pushes nothing. The release workflow builds and checks
the image on every run; while the repository variable `CLOUDMAP_PUBLISH_IMAGE` is `true`,
it pushes each version once, signed and with its SBOM.

### Enrolling a machine that holds nothing

A freshly created Lambda or Fargate task has no ingest token, and the two obvious ways
to give it one are both wrong: a Terraform input is written verbatim into tfstate and
into every saved plan, and a CloudFormation quick-create parameter travels in a query
string. So `discover --push` and `agent` accept an **enrolment pair** instead, and trade
it for a token at `POST …/enrol` on the first contact:

```sh
export CLOUDMAP_ENROLMENT_CODE="…"   # single use, 60 minutes, from the Install page
export CLOUDMAP_STACK_NONCE="…"      # minted beside it; the exchange needs both
npx @mihari/cloudmap-cli agent --source aws --url https://example.invalid/v1/ingest/cloudmap
```

`--enrol-code` and `--stack-nonce` are the flag form. **A configured token always
wins:** when `CLOUDMAP_TOKEN` resolves to anything, the pair is left unspent, because a
code is single-use and a re-deploy that already holds its token must not burn the one
credential a real re-enrolment would need.

Both halves join the secret register the instant they are resolved, and so does the
token the instant it is parsed — before either can reach a stream. The enrol route is
the only route of the ingest API that takes no bearer token, which makes it the easiest
one in the product to impersonate, so the CLI never repeats that endpoint's own error
text: only the HTTP status and an `error.code` in the wire vocabulary's own shape, which
cannot carry a credential.

[`deploy/`](../../deploy) holds the ready-made shapes: a Terraform module for Lambda, one
for a scheduled Fargate task, and a CloudFormation quick-create template.

### Rotating the key

```sh
npx @mihari/cloudmap-cli agent --rotate-key --scope-id <externalId> --key-file ~/.mihari/cloudmap-agent.key
```

One `rotate-key` message carries both public keys and is signed twice — once with the
pinned key, once with the new one, over the same preimage — which is proof of possession
of both, so the server swaps them atomically and no administrator has to confirm a
fingerprint again. The old key is refused from the next request on. `agent --rotate-key`
writes the new seed into the key file; `keygen --rotate --scope-id <externalId>` prints
it once instead, for a masked CI variable.

## Vendor icons are fetched, never shipped

The official AWS, Azure and Google Cloud architecture icon sets are **not open source**.
The npm packaging of one of them may be MIT, but the artwork inside is under the vendor's
own terms — `NOASSERTION` — and the Azure and Google Cloud archives are proprietary. The
published packages therefore carry none of it, and a test asserts there is zero
vendor artwork inside `@mihari/cloudmap`. Without any of it, cloudmap still draws every
resource: the bundled Tier-1 chain resolves a category glyph, then a plain tile, so a map
is never blank — vendor icons are an upgrade, not a requirement.

Whoever wants those icons fetches them, on their own machine, having acknowledged whose
terms they are accepting:

```sh
npx @mihari/cloudmap-cli icons list          # the three sets, their terms, what is cached
npx @mihari/cloudmap-cli icons attribution --format json   # the lines an About panel displays
```

`icons fetch <set>` refuses without `--accept-terms`, and the refusal names the set, the
terms and the page they are published on: cloudmap neither restates nor interprets a
vendor's licence. Every byte is then checked against a sha256 — the pin
`icons.manifest.json` carries, or the `--sha256` you verified yourself — **before**
anything is written, and a mismatch aborts naming the file and both digests, because
silently accepting different bytes than the manifest records is how a supply chain goes
wrong. An archive you already downloaded is read with `--from <file>`; a plaintext `http://`
URL is refused unless it is a loopback mirror.

What lands is the archive and a record of its digest, in `~/.config/cloudmap/icons/<set>/`
(`$CLOUDMAP_ICONS_DIR` overrides it) — your cache, never the installed package. Unpack it
where you like and register the symbols at runtime with `registerVendorIcons()` from
`@mihari/cloudmap/icons`. For AWS, `@aws-icons/svg` packages the same artwork and is
declared as an **optional peer**: it is never installed for you, never a dependency and
never bundled.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | ok |
| `1` | unexpected error (unknown command, bad flags, I/O) |
| `2` | partial coverage — the snapshot was written, but a coverage row is not `ok` |
| `3` | validation error (the input, or the snapshot produced from it, fails the schema) |
| `4` | authentication, authorisation or a missing credential |
| `5` | the server refused the push (pending or disabled scope, refused key, quota, payload too large, rate limit) |

## Secrets are never command-line values

`ps`, shell history, CI job logs and unit files all keep a command line, so this CLI
refuses to take a secret as one. There is no `--token <value>` and no `--key <value>`.

| Secret | Where it comes from |
|---|---|
| Ingest token | `CLOUDMAP_TOKEN`, `--token-file <path>` or `--token-stdin` |
| Ed25519 signing seed | the environment variable named by `--key-env` (default `CLOUDMAP_AGENT_KEY`), or `--key-file <path>` — keep that file `0600` |
| Ingest URL | `--url`, a named context, or `CLOUDMAP_INGEST_URL` |
| Enrolment pair | `CLOUDMAP_ENROLMENT_CODE` / `CLOUDMAP_STACK_NONCE`, or `--enrol-code` / `--stack-nonce` |

The enrolment pair is the one credential this CLI *will* take as a command-line value,
and the reason is that it is not the same kind of thing: it is single-use, it dies sixty
minutes after it was minted, it is worth nothing without its partner, and the product's
own quick-create link already puts it in a URL query string on purpose. A token, by
contrast, is long-lived and works everywhere, which is why there is no flag that accepts
one. Both halves are registered as secrets the moment they are parsed, so nothing this
process writes can echo them back.

The agent goes further: every stream it writes is filtered for the token and the seed
before it is written, so no exception message, server body or configuration echo can
carry one out. `cloudmap agent` never puts either in `argv`, so `ps` and a crash dump
have nothing to show.

`keygen --ci` prints the seed once, on stdout, for you to paste into a **masked and
protected** CI variable. It is never written to a file, a log or the terminal again.

## Pushing a snapshot

```sh
export CLOUDMAP_TOKEN="…"          # from the ingest source
export CLOUDMAP_AGENT_KEY="…"      # the seed keygen --ci printed
npx @mihari/cloudmap-cli push graph.json --url https://example.invalid/v1/ingest/cloudmap
```

The first push of a new agent registers it and the server answers
`202 { accepted: false, scopeStatus: 'pending' }`. The CLI then prints the key
fingerprint and exits `5`: an administrator has to compare that fingerprint and approve
the agent before any snapshot is accepted. Run the same command again once approved.

For a declared (infrastructure-as-code) push, add `--kind declared --ref <commit sha>`;
it goes to the imports route and never counts as live inventory.

### Named contexts

`~/.config/cloudmap/config.json` (override the directory with `CLOUDMAP_CONFIG_DIR`)
holds named endpoints, so a repeated push needs one flag:

```json
{
  "defaultContext": "prod",
  "contexts": [
    { "name": "prod", "url": "https://example.invalid/v1/ingest/cloudmap", "tokenFile": "~/.config/cloudmap/prod.token" }
  ]
}
```

```sh
npx @mihari/cloudmap-cli push graph.json --context prod
```

A context holds the **path** of a token file, never a token; keep that file `0600`.

## No credential for the IaC path

`import`, `validate`, `diff`, `layout`, `render`, `serve`, `blueprint` and `manual` read
local files only. They need no cloud credential, make no network call, and no provider
package has to be installed. `serve` binds the loopback interface and serves only files it read from the
installed package at start-up; the page it serves fetches nothing off this machine. `doctor` lists the optional packages and what each one unlocks.

Licence: MIT.
