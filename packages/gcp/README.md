# `@mihari/cloudmap-gcp`

The Google Cloud discovery provider for [`@mihari/cloudmap`](../cloudmap). It
turns an organization, a folder or a project into a `cloudmap.snapshot/v1`
snapshot through **Cloud Asset Inventory**, and through nothing else.

```ts
import { buildSnapshot, createCaiSource, discover } from '@mihari/cloudmap-gcp';

const source = await createCaiSource();
const { assets, coverage } = await discover(source, { scope: 'organizations/700100200300' });
const snapshot = await buildSnapshot(assets, { coverage });
```

## What it reads

One `searchAllResources` stream, pages of 500, under an **enumerated read
mask** — the placement, naming and ancestry fields, never `*` and never
`versionedResources`. Plus one `listAssets(RESOURCE)` stream for what the search
index does not carry. `RESOURCE_DATA` and `IAM_POLICY` are never requested.

No object, no row, no log line. The metadata that survives into `raw` is the
metadata the read mask asked for. Of each listed resource the provider keeps
the name, the state, the labels, the creation time and, for a Compute Engine
instance, its numeric id, as an alias: it is the `host.id` the telemetry of the
machine carries, so that telemetry links to the instance.

## Containment is CAI's, not ours

Every CAI asset carries its ancestry: `projects/… → folders/… →
organizations/…`, innermost first. That chain *is* the containment tree, so
folder and project nesting costs one field read and this package never parses a
resource name to guess a parent — a name tells you the project an asset was
created in, never which folder that project was later moved to.

The organization, the folders and the projects are rarely returned by a resource
search, so `scopeRows()` synthesises one row per distinct ancestor. A project row
is an `account` and a folder row is a `folder`, which is exactly what the
engine's Group By walks the tree for: `groupBy: ['folder', 'project']` nests a
Cloud SQL instance under its project under its folder with no extra call.

## The grant

```sh
cloudmap policy gcp
```

```
roles/cloudasset.viewer
roles/browser
```

The text belongs to the engine (`@mihari/cloudmap/policy`), so it prints with no
provider package installed, and `policy()` here re-exports it rather than
restating it. `roles/viewer` is never requested: it reads object metadata, table
data and log entries across the whole scope.

## The SDK is optional

`@google-cloud/asset` is an **optional** dependency loaded by a dynamic import
inside `source.ts`, the only file in the package that knows it exists. Everything
else — discovery, ancestry, normalisation, snapshot assembly — runs on recorded
fixtures with nothing installed, which is how the whole test suite runs and why
it never opens a socket.

Authentication is **Application Default Credentials** only. The package reads no
key file, accepts no key file path, and no credential ever reaches a snapshot.

## Deploying it

[`deploy/gcp-cloud-run-job`](../../deploy/gcp-cloud-run-job) is the customer-side
scheduled agent: a Cloud Run job, a Cloud Scheduler trigger and an enrolment
envelope in Secret Manager. **The ingest token is never a deployment input** —
the module's README explains why at length.

## Licence

MIT.
