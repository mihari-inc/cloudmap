# The cloudmap model

`@mihari/cloudmap` describes any cloud estate — AWS, Azure, GCP, Kubernetes or an
infrastructure-as-code state — with one small, vendor-neutral model: **resources**
(nodes), **relationships** (edges), a **snapshot** that carries both at one instant,
and **views** that say how to look at it. The model is defined once as
[zod](https://zod.dev) schemas in `packages/cloudmap/src/model/`; the TypeScript
types are inferred from those schemas and the JSON Schema
`packages/cloudmap/schema/cloudmap.snapshot.v1.json` is generated from them, so
the validator, the types and the published contract cannot drift.

```ts
import { validateSnapshot, resourceId, contentHash, resolveType } from '@mihari/cloudmap';

const snapshot = validateSnapshot(JSON.parse(body));          // throws CloudmapError E_SNAPSHOT_INVALID
const id = await resourceId('aws', 'AWS::EC2::Instance', '123456789012', 'arn:aws:ec2:…:instance/i-1');
const same = (await contentHash(snapshot)) === snapshot.id;   // true for any well-formed snapshot
resolveType('kubernetes', 'apps/v1/Deployment');              // { kind: 'k8s_workload', category: 'compute', … }
```

## Resource

A resource is one thing that exists in an estate. Every provider normalises its
native objects onto this shape; provider detail survives in `type`, `raw` and `akas`.

| Field | Type | Meaning |
|---|---|---|
| `id` | string (26 chars) | Engine id — see [Identity](#identity). Stable across scans, providers and IaC imports. |
| `urn` | string | Human-readable locator `cm:<provider>:<account>:<region|global>:<type>:<local>`. Never used for joins. |
| `nativeId` | string | The provider's own identifier, verbatim: ARN, lower-cased ARM id, GCP full resource name, Kubernetes `metadata.uid`, or `tf:<address>` for an IaC row without a live twin. |
| `akas` | string[] | Other names the same thing is known by: instance id, ENI id, IPs, DNS names, Kubernetes `providerID`, OpenTelemetry `host.id` … Entity linking looks here, and at `name` only where the provider makes it an identifier (a Kubernetes `metadata.name`, a function or ECS service name), never at a display name. |
| `provider` | `aws` \| `azure` \| `gcp` \| `kubernetes` \| `terraform` | The target cloud after alias resolution. `terraform` only for IaC rows whose type is not in the alias table. |
| `type` | string | Provider-native type, verbatim: `AWS::EC2::Instance`, `microsoft.compute/virtualmachines`, `compute.googleapis.com/Instance`, `apps/v1/Deployment`, `terraform:random_pet`. |
| `kind`, `category` | string (open unions) | cloudmap's taxonomy — see [Kinds and categories](#kinds-and-categories). |
| `service` | string | Short service name: `ec2`, `elbv2`, `apps`, `compute`. |
| `name` | string | Display name (`Name` tag, `metadata.name`, resource name). Customer-controlled: renderers escape it. |
| `scope` | `{ provider, account, region?, zone? }` | Where the resource lives. `account` is the account id, subscription id, project id or cluster uid. |
| `parentId` | string \| null | Exactly one parent — the containment tree. Availability zones are never nodes. |
| `placement?` | `{ networkId?, subnetId?, zone? }` | Network placement used for grouping and for zone bands. |
| `state`, `stateRaw?` | enum, string | Normalised lifecycle (`running`, `stopped`, `pending`, `terminated`, `available`, `creating`, `deleting`, `error`, `unknown`) plus the provider's own word. |
| `tags` | record | Tags / labels as strings. |
| `createdAt?` | ISO timestamp | Creation time when the provider exposes one. |
| `network?` | `{ privateIps, publicIps, dnsNames, ports? }` | Addressing facts. |
| `exposure` | `public` \| `internal` \| `none` \| `unknown` | Network exposure classification. |
| `size?` | `{ cpu?, memoryMb?, storageGb? }` | Capacity facts. |
| `cost?` | `{ hints, monthlyEstimate?, currency?, confidence? }` | `hints` are the inputs a price source needs (`instanceType`, `engine` …); estimates are added by a cost module, never by discovery. |
| `raw` | unknown | Allowlisted provider payload, scrubbed of secrets and capped at 32 KB. Never environment values or user data. |
| `rawHash` | sha256 hex | Hash of the canonical JSON of `raw`; drives change detection. |
| `provenance` | `{ source, observedAt, firstSeenAt?, lastSeenAt? }` | Where and when the row was observed. `firstSeenAt` / `lastSeenAt` are **server facts**: a pusher never fills them, a server that stores snapshots owns them. |

## Relationship

An edge between two resources, identified by `key = "<type>|<from>|<to>"`.

| Field | Meaning |
|---|---|
| `type` | Open union. Documented: `contains`, `attached_to`, `member_of`, `runs_on`, `routes_to`, `secured_by`, `depends_on`, `exposes`, `peers_with`, `represents`. |
| `from`, `to` | Resource ids. |
| `confidence` | `authoritative` (the provider says so), `inferred` (a rule derived it), `declared` (an IaC file or a host-supplied link says so). Semantics are frozen. |
| `source` | Same vocabulary as `provenance.source`. |
| `attrs?` | `{ port?, protocol?, path?, rule? }` — the facts that justify the edge. |
| `provenance?` | `{ observedAt, firstSeenAt?, lastSeenAt? }` — optional on the wire, never hashed. |

`contains` edges are derived from `parentId` and are not stored twice. `represents`
links two resources that are the same physical thing seen from two systems
(a Kubernetes node and the cloud instance behind it, a PersistentVolume and its disk).

## Snapshot

A complete, self-describing picture of an estate at one instant.

| Field | Meaning |
|---|---|
| `schema` | Always `cloudmap.snapshot/v1`. |
| `id` | `contentHash(snapshot)` — content-derived, so two pushes of an unchanged estate produce the same id. |
| `takenAt` | ISO timestamp. |
| `kind` | `live` (observed by a provider) or `declared` (imported from IaC state or plan). |
| `ref?` | Deploy sha or `tfstate serial+lineage` for declared snapshots. |
| `scopes` | `ScopeRef[]` — `{ provider, externalId, name?, platform?, region? }`; `externalId` equals `scope.account`. |
| `coverage` | One row per `(provider, region, service)` with `status` `ok` \| `denied` \| `throttled` \| `timeout` \| `truncated` \| `unsupported`, optional `rows` and `error` (the field is `error`, never `message`). Partial results are normal and never thrown. |
| `resources`, `relationships` | The graph. |
| `stats` | `{ resources, relationships, byKind }` — `computeStats()` produces it deterministically. |

`SnapshotDiff` (`from`, `to`, `added`, `removed`, `changed[{ id, delta }]`,
`relAdded`, `relRemoved`) is the result of comparing two snapshots by id and `rawHash`.

### Content hash

```
contentHash = sha256(canonicalJSON({
  resources:     sortBy(id)  → { id, rawHash, parentId, tags, state, exposure, network, size, costHints },
  relationships: sortBy(key) → { key, confidence, attrs },
}))  // hex
```

It deliberately excludes `provenance`, every timestamp, `coverage` and `stats`, so
a server can apply the rule "identical push bumps `lastSeenAt`, never inserts".
Canonical JSON sorts object keys recursively and drops `undefined` members.

## Identity

```
id = base32(sha256(providerId + '|' + typeKey + '|' + scope.account + '|' + nativeId)).slice(0, 26)
```

- The four inputs are joined with a single `|`, UTF-8 encoded, never trimmed or normalised.
- `base32` is the RFC 4648 §6 alphabet (`a-z2-7`), lower-case, without padding; the id is the first 26 characters (130 bits).
- `providerId` is the target cloud after alias resolution; `terraform` is hashed only for unaliased `terraform:<type>` rows.
- `typeKey` is the verbatim type for AWS/Azure/GCP and `group/Kind` **without the version** for Kubernetes (`apps/Deployment`, `core/Pod`), so an API-version promotion never changes the id of an object whose `metadata.uid` did not change. `Resource.type` still stores the verbatim `apiVersion/kind`.
- `scope.account` and `nativeId` are the values described in the Resource table.

Consequence: a Terraform `aws_instance` whose `arn` attribute is known has **exactly**
the same id as the live EC2 instance, which is what drift overlays and plan previews
rely on. Three published vectors live in `fixtures/ids.json` (an AWS ARN, one
Kubernetes uid listed through two `apiVersion`s, one unaliased Terraform address) and
are loaded unchanged by the package tests; downstream consumers are encouraged to
load the same file. The recipe is part of the v1 contract: changing it means `v2`.

Helpers: `resourceId()`, `typeKeyOf()`, `k8sTypeKey()`, `buildUrn()` / `parseUrn()`
(`:` inside `account` or `local` is written `%3A`; the type stays verbatim),
`addAkas()`, `hasAka()`, `canonicalJson()`, `rawHash()`, `contentHash()`. All hashing
goes through WebCrypto (`crypto.subtle.digest`), so the same code runs in Node,
Deno, Bun, Cloudflare Workers and browsers; the functions are therefore `async`.

## Kinds and categories

`kind` and `category` are cloudmap-owned, provider-neutral classifications. Both are
**open unions**: the documented values below are what the package emits today, new
values may be added within a major, and consumers must treat anything else as
`unknown` (render it with the category glyph).

**Kinds** — `organization`, `account`, `folder`, `resource_group`, `region`,
`availability_zone`, `network`, `subnet`, `network_interface`, `ip_address`, `route_table`, `route`, `internet_gateway`,
`nat_gateway`, `vpn_gateway`, `customer_gateway`, `transit_gateway`, `dx_connection`,
`gateway`, `peering`, `security_group`, `network_acl`, `firewall_rule`, `load_balancer`,
`target_group`, `cdn`, `api`, `dns_zone`, `dns_record`, `certificate`, `instance`,
`instance_group`, `container_cluster`, `node_pool`, `k8s_node`, `k8s_namespace`,
`k8s_workload`, `k8s_pod`, `k8s_service`, `k8s_ingress`, `container`, `function`,
`database`, `cache`, `queue`, `topic`, `stream`, `bucket`, `volume`, `snapshot`, `image`,
`registry`, `secret`, `key`, `iam_role`, `iam_user`, `iam_policy`, `unknown`.

**Categories** (13) — `compute`, `storage`, `networking`, `database`, `messaging`,
`security`, `access_control`, `dns`, `management`, `monitoring`, `devops`, `ai`, `unknown`.

`KIND_CATEGORY` maps every kind to its category (`categoryOf(kind)`).

### Type registry

`resolveType(provider, type)` maps a provider-native type onto `{ kind, category,
service, typeKey, known }` and **never throws**: an unregistered type resolves to
`kind: 'unknown'` with a category guessed from its service (AWS), ARM namespace
(Azure) or API (GCP). The AWS rows are generated from the CloudFormation resource
specification (`src/registry/aws-types.json`, do not edit by hand); the Kubernetes rows
are hand-written and keyed by version-less `group/Kind`. `createRegistry(entries)`
builds an immutable registry and `registry.with(more)` returns a new one — nothing is
registered globally.

`resolveIacType(name, format)` translates Terraform (`aws_instance`), Pulumi
(`aws:ec2/instance:Instance`) and CloudFormation type names through the alias table
(`TYPE_ALIASES`, about 250 rows) before resolving. Azure (`azurerm_*`) and GCP
(`google_*`) aliases resolve to their canonical ARM / Cloud Asset Inventory types with
`kind: 'unknown'` and a category fallback until those providers ship their registries.
Names the table does not know stay under the `terraform` provider as `terraform:<type>`.

## View and overlays

A `View` is a saved way of looking at a snapshot — layout output is kept out of the graph:

| Field | Meaning |
|---|---|
| `name` | Display name. |
| `filter` | Boolean grammar: `type=ec2 AND (env=prod OR env=staging)`, `NOT`, `tag:k=v`. |
| `groupBy` | Ordered group keys, outermost first. Documented keys: `account`, `region`, `resource_group`, `project`, `folder`, `vpc`, `subnet`, `zone`, `security_group`, `network_acl`, `namespace`, `module`, `identity`, `tag:<key>` (open union). |
| `projection` | `2d` or `iso`. |
| `excludedKinds` | Kinds hidden from the drawing. The default Infrastructure preset hides `volume`, `nat_gateway`, `internet_gateway`, `vpn_gateway`, `customer_gateway` (`INFRASTRUCTURE_PRESET_EXCLUDED_KINDS`). |
| `overlay?`, `theme?` | Overlay to apply; `dark` or `light`. |

Overlays are computed by a host, never by the package, and applied to the drawing:
an `Overlay` is `{ kind, window?, cells }` where each `OverlayCell` (keyed by resource
id) carries `badges[]` (`{ kind, label?, count?, severity?, source?, confidence?, href? }`),
an optional `status` (`ok` \| `degraded` \| `down`), `pins[]`, `arcs[]` and
`facts[]` (`{ label, value, source, confidence, href? }`). This is the only overlay shape.

## Entities

Telemetry entities (`Entity`: `service`, `service.instance`, `host`, `container`,
`k8s.cluster`, `k8s.namespace`, `k8s.node`, `k8s.pod`, `cloud.account`) carry
OpenTelemetry-shaped `identifying` attributes and link to resources through
`akas`/`nativeId` lookups. A host may supply `ExplicitLink[]`; those win with
confidence `declared`.

A `host` is matched exactly by the id its cloud gives the machine, which the machine can
read from its metadata service and send as `host.id`. It is looked up in `akas`: the
instance id of an AWS instance, the `vmId` of an Azure virtual machine, the numeric id of
a Compute Engine instance. The Azure id is read from the Resource Graph row, so a machine
that is not a row of the `Resources` table (an instance of a scale set in Uniform
orchestration) has none; the Google Cloud id is read from the `listAssets` row, so an
instance that only the search index returned has none.

## Scene graph

Layout produces a `SceneGraph` — `nodes` (`SceneNode`: `id`, `kind`, `rect`, `depth`,
`parentId`, `icon`, `label`, `badges`, `summary?`, `status?`, `instanceOf?`), `edges`
(`SceneEdge`: routed `points` plus the relationship `kind` and `confidence`), `bands`
(one per availability zone inside a container), `bounds` and `projection`. It carries
**semantic roles only** — never colours; colours resolve in the renderer or the host
CSS. `instanceOf` marks the extra drawings of one resource under a membership Group By
(an instance in two security groups is drawn twice; both nodes share `instanceOf`).

## Compatibility

`cloudmap.snapshot/v1` is frozen and additive-only: new optional fields may appear in a
minor release; renames, removals, type changes, tightened enums or a new id recipe
require `cloudmap.snapshot/v2`, published as a new schema file next to v1. Servers accept
both for a 12-month window. The generated JSON Schema is committed and CI fails when it
drifts from the zod model (`pnpm schema` regenerates it).
