# Egress

Which hosts cloudmap talks to, and why. Written so a security team can turn it
into an allow-list without reading the source.

The short version: **the engine itself makes no outbound call.** Everything on
this page is made by something built *on top of* the engine — a provider
package, the agent, the CLI's push step, or the package manager at install time
— and every destination is either a cloud API you already trust or a URL you
supplied yourself.

## 1. The engine makes no outbound call

`@mihari/cloudmap` — the model, the IaC importers, the graph builder, the
filter language, the layout, the renderers, the icons and the wire protocol —
contains no HTTP client, no socket, no DNS lookup and no `fetch`. It is a set of
pure functions over data you hand it. Concretely:

- Snapshots, resources and relationships are values in memory. Nothing fetches
  them; the caller supplies them.
- The IaC importers read Terraform state and plan JSON you have already
  produced. They never call a Terraform provider, a state backend or a registry.
- The renderers emit SVG, PNG and JSON as strings and buffers. SVG output has no
  `<image href="http…">`, no `@import`, no web font and no remote reference of
  any kind — icons are inlined from the bundled sprite, so an exported diagram
  opens identically on an air-gapped machine.
- The protocol module signs, chunks and verifies payloads. It builds the bytes
  and the headers; the transport is the caller's, so the engine never chooses a
  destination.
- `cloudmap serve <graph.json>` starts a local viewer bound to loopback. It
  serves files from the package and makes no request off the machine.

This is a property worth testing, not just asserting: a snapshot rendered on a
host with no network route produces byte-identical output to one rendered on a
connected host.

### The playground page

`playground/` is a static page that drops a Terraform state into the engine and
draws it. It runs the same rule and is held to it by a test rather than by this
paragraph: every byte it loads — the engine bundle, the elkjs layout worker, the
stylesheet, the icons inside the SVG — is served from its own origin. There is no
webfont, no CDN script, no analytics beacon and no upload endpoint, and
`playground/tests/drop.spec.ts` records every request the page makes in a real
browser and fails when one of them leaves the origin.

It needs no COOP/COEP headers, which is why it can be hosted anywhere static:
elkjs is GWT-compiled JavaScript talking to the page over `postMessage`, never
`SharedArrayBuffer`.

## 2. What the provider packages contact

Discovery needs to read your estate, so the provider packages — installed
separately, never pulled in by the engine — call the cloud control planes:

| Package | Hosts | Why |
|---|---|---|
| AWS | the regional AWS service endpoints for the services in the policy (`ec2`, `elasticloadbalancing`, `autoscaling`, `ecs`, `eks`, `rds`, `lambda`, `s3`, `sqs`, `sns`, `dynamodb`, `cloudfront`, `route53`, `elasticache`, `apigateway`, `tagging`), plus `sts` and `iam` | list and describe the inventory; `sts:GetCallerIdentity` to identify the caller, `iam:SimulatePrincipalPolicy` for the start-up self-check |
| Kubernetes | the API server your kubeconfig or in-cluster ServiceAccount points at | list and watch the inventory kinds; `SelfSubjectRulesReview` for the start-up self-check; in a pod given `CLOUDMAP_KEY_SECRET`, read and patch that one Secret, where the agent keeps its key |

Two things follow. First, these are the same endpoints your own tooling already
reaches; discovery adds no new destination. Second, the credentials stay where
they are — the packages use the ambient credential chain (instance profile,
IRSA/Pod Identity, ECS task role, kubeconfig) and never transmit a credential
anywhere.

Everything read is **read-only**: the shipped policies (`cloudmap policy aws`,
`cloudmap policy k8s`, and `src/policy/` in this repository) enumerate every
action, with no service wildcard, and the agent refuses to start when the
self-check finds it holds write permissions it should not have.

VPC endpoints work: nothing in the provider packages requires the public
internet, so an estate that already routes AWS API traffic through interface
endpoints keeps doing so.

## 3. What the agent contacts

The agent pushes snapshots to **one** host: the ingest URL the operator
configures. There is no default, no fallback and no discovery step — if you do
not supply a URL, nothing is pushed. That single destination is where every
snapshot, `hello`, heartbeat and key-rotation message goes.

What travels there is a signed, compressed payload described in
[`protocol/snapshot-v1.md`](./protocol/snapshot-v1.md); what it contains is
constrained by the scrubber and by the positive field allow-list, which run
before anything is serialised. Secrets, environment variable values, Kubernetes
`Secret` and `ConfigMap` objects and container arguments never reach the wire
because they are never collected.

The agent contacts nothing else. No telemetry, no update check, no crash
reporter, no license server, no analytics.

## 4. What the CLI contacts

`cloudmap` reads files and writes files. The subcommands that render, import,
diff, filter or print a policy are entirely local — `cloudmap policy aws` prints
text that ships inside the package, so it works offline and works with no
provider package installed.

Two subcommands can leave the machine, and only on your instruction:

- `cloudmap discover <cloud>` — reaches the provider package's endpoints in
  section 2.
- the push step (`cloudmap agent`, or `--push` on a discovery run) — reaches the
  ingest URL in section 3.

Both are opt-in and both name their destination in their own output.

## 5. Install time

`npm`/`pnpm`/`yarn` fetch the packages from your configured registry — the
public npm registry by default, your mirror if you have one. That is the package
manager's egress, not the engine's, and it happens once per install.

The optional dependencies deserve a note because they change what gets fetched:
`@resvg/resvg-js` (PNG rasterisation) and `@dagrejs/dagre` (fallback layout)
resolve platform binaries or code from the same registry. Skipping optional
dependencies is supported; PNG export is then unavailable and layout falls back
to the bundled engine.

No install script in this package downloads anything from anywhere else. There
is no postinstall binary fetch, no font download and no icon CDN.

## 6. Summary for an allow-list

| Who | Destination | When | Avoidable? |
|---|---|---|---|
| the engine | — | never | n/a |
| provider package (AWS) | AWS service endpoints, incl. via VPC endpoints | during discovery | only by not discovering |
| provider package (Kubernetes) | your API server | during discovery | only by not discovering |
| agent / `--push` | the ingest URL you configured | on push | yes — omit the URL |
| package manager | your npm registry | at install | yes — vendor the tarball |

If a host appears in your egress logs that is not in this table, it did not come
from this package. Please open an issue.
