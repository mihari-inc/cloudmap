# Publishing the agent artefact — requirements, and what they wait on

**Status: blocked.** Nothing is published to any S3 bucket today. The
quick-create path needs a Mihari-owned AWS account for the per-region Lambda zip
buckets, and there is none.

Until there is, **the supported way to deploy the agent is the Terraform
module in [`../aws-lambda`](../aws-lambda)**, which builds its own bundle from
the npm tarball and never fetches a zip we host. The release pipeline still
builds, checksums and signs the zip on every release — it is attached to the
GitHub release, and the sha256 is printed in the release notes — so the day the
account exists, publishing is a secret and a bucket, not a new artefact.

## The one fact everything below follows from

**CloudFormation verifies neither a cosign signature nor a checksum when it
fetches `Code.S3Bucket` / `Code.S3Key`.** It reads whatever bytes S3 hands back
at that key and that version, and builds the customer's Lambda and IAM role out
of them. The signature the release workflow makes is real and worth having — it
is what a human, or a Terraform pipeline, verifies before trusting the file —
but on the quick-create path nothing checks it. `AWS::Lambda::Function` has no
digest property to check it against.

So on that path **immutability is the only integrity control that exists**, and
it has to be complete: an attacker who can replace an object, or a colleague who
can overwrite one by accident, silently changes the IAM role every future
customer grants.

## What the buckets must be

One bucket per supported region — Lambda refuses a cross-region `Code.S3Bucket`,
so a customer launching in `eu-central-1` reads bytes from a bucket there.

| Requirement | Why |
| --- | --- |
| **Versioning enabled** | Without version ids there is nothing to pin, and `Code.S3ObjectVersion` becomes impossible rather than merely absent. |
| **Object Lock enabled, default retention in COMPLIANCE mode** | Published bytes must be unreplaceable. GOVERNANCE mode is bypassable by any principal holding `s3:BypassGovernanceRetention` — including a compromised release pipeline, which is the exact threat. COMPLIANCE binds the root account too. |
| **MFA delete enabled** | Object Lock protects a version's bytes; MFA delete is what stops the *versioning configuration itself* being suspended and the bucket being emptied by a stolen pipeline credential. |
| **Default encryption (SSE-S3 is enough)** | The artefact is public code, so this is hygiene rather than confidentiality. |
| **Public read on the objects only, never on the bucket** | The console fetches the template and Lambda fetches the zip unauthenticated; nothing needs to list the bucket. |
| **Access logging to a separate, locked bucket** | The only way to answer "who fetched which version" after the fact. |

Two operational facts that bite if they are discovered late:

- **Object Lock can only be turned on when the bucket is created.** Enabling it
  on an existing bucket needs an AWS Support request. Create the buckets with
  `--object-lock-enabled-for-bucket`, or create them again.
- **MFA delete can only be set by the bucket-owner *root* account**, with a
  hardware or virtual MFA device, through the CLI or the REST API — not from the
  console, and not by an IAM user or an assumed role. Plan for a root session.
- **COMPLIANCE retention cannot be shortened or removed by anyone.** Pick the
  window deliberately (ten years is the working assumption); those bytes are
  then permanent. They are a few tens of megabytes per release, so the cost of
  being wrong is storage, not risk.

## The layout, and why the paths carry the version

```
s3://<bucket>/agent/<version>/cloudmap-agent-<version>.zip
s3://<bucket>/stack/<version>/quick-create.yaml
```

Both objects sit under an **immutable per-version prefix**, and the template URL
the Install page builds embeds the template's own version id:

```
https://<bucket>.s3.<region>.amazonaws.com/stack/<version>/quick-create.yaml?versionId=<id>
```

A quick-create link is pasted into tickets, wikis and runbooks and is clicked
months later. A link naming a mutable key means "whatever is at that key the day
someone clicks it"; a link naming a version means the reviewed template. The
same argument, one layer down, is why `AgentObjectVersion` is a **required
parameter with no default** in `quick-create.yaml` and why `Code.S3ObjectVersion`
reads from it: an unpinned launch must be impossible, not merely discouraged.

The same bytes go to every region — the sha256 in the release notes is one
value, not one per region — so a customer can verify a download from any of them
against the digest the release published.

## What CI asserts, and when

[`verify-publication.mjs`](./verify-publication.mjs) is the guard. It takes a
JSON descriptor of what actually happened — the `put-object` answers, the
`get-bucket-versioning` answer, the `get-object-lock-configuration` answer — and
fails the job unless **all** of the following hold:

1. the upload returned a `VersionId`, and the `AgentObjectVersion` the Install
   page will hand the console **equals that version id**;
2. the sha256 published with the release is the digest of the object uploaded;
3. the artefact and template keys sit under `/<version>/`;
4. the published template's bytes are this repository's `quick-create.yaml`;
5. the template URL pins the template's own version id;
6. bucket versioning is `Enabled` and MFA delete is `Enabled`;
7. Object Lock is `Enabled` with default retention in `COMPLIANCE` mode;
8. `quick-create.yaml` still wires `Code.S3ObjectVersion` to the
   `AgentObjectVersion` parameter, and that parameter still has no default.

It is a pure function over that document: no AWS call, no credential, no
network. That is what lets it be tested from fixtures today
(`packages/cli/src/commands/artefact.test.ts`) and run for real on the day the
account exists.

In [`.github/workflows/release.yml`](../../.github/workflows/release.yml) the
`publish-agent-bucket` job is **present and skipped**. Its switch is the single
secret `CLOUDMAP_ARTEFACT_ROLE_ARN`; while it is unset the job prints the
missing account and what unblocking needs, and publishes nothing.

## Unblocking it

1. Create the account and one bucket per supported region, with the settings in
   the table above.
2. Add an OIDC role trusted by this repository's release workflow, with
   `s3:PutObject` on `agent/*` and `stack/*` **and nothing else** — no delete, no
   `s3:BypassGovernanceRetention`, no bucket configuration.
3. Set the `CLOUDMAP_ARTEFACT_ROLE_ARN` secret and the
   `CLOUDMAP_ARTEFACT_BUCKET` / `CLOUDMAP_ARTEFACT_REGION` variables. The job
   turns itself on.
4. Point the app at the result: `CLOUDMAP_AWS_TEMPLATE_URL`,
   `CLOUDMAP_AWS_TEMPLATE_VERSION_ID`, `CLOUDMAP_AWS_TEMPLATE_SHA256`,
   `CLOUDMAP_AWS_AGENT_VERSION` and `CLOUDMAP_AWS_AGENT_SHA256`. The Install
   page's AWS tab offers the one-click stack only when the first three are set,
   and prints the agent digest whenever the last two are.

## A note on reproducing the zip

[`../aws-lambda/pack-artefact.mjs`](../aws-lambda/pack-artefact.mjs) sorts
entries, flattens every timestamp to the DOS epoch and normalises permissions,
so packing the same staged bundle twice gives the same digest. The staged bundle
is an `npm install` of pinned versions, and the deflate stream is a function of
the zlib that Node was built with — so a rebuild on a different Node may differ
in bytes while holding the same files. The digest we publish is of the bytes we
uploaded, which is what a downloader checks; the `.manifest.json` beside the zip
lists every path it contains, for the case where a reviewer wants to diff a
binary nobody can diff.
