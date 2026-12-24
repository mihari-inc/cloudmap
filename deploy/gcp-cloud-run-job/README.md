# `deploy/gcp-cloud-run-job` — the scheduled cloud map agent for Google Cloud

A Terraform module that puts a read-only inventory agent in your organization:
one Cloud Run job, one Cloud Scheduler trigger, one service account holding two
predefined roles, and two Secret Manager secrets — one Terraform writes, one the
agent writes.

It discovers your estate through Cloud Asset Inventory and pushes a topology
snapshot. It never reads a data plane: no object contents, no table rows, no log
entries. The roles it binds are the document `cloudmap policy gcp` prints, and
`roles.auto.tfvars.json` is generated from that same document, so you can diff
the two before you apply.

```sh
terraform init
terraform apply \
  -var 'project_id=lantern-ops' \
  -var 'discovery_scope=organizations/700100200300' \
  -var 'ingest_url=https://<your-host>/v1/ingest/cloudmap' \
  -var 'agent_image=europe-docker.pkg.dev/<project>/<repo>/cloudmap-agent@sha256:<digest>' \
  -var 'enrolment_code=<from the Install page>' \
  -var 'stack_nonce=<from the Install page>'
```

The first discovery pass runs during that `apply`. You do not wait for the
schedule.

---

## Why there is no `ingest_token` variable, and never will be

The same argument as [`../aws-lambda`](../aws-lambda/README.md), and it is not
weaker on Google Cloud.

**Terraform writes every input value into the state file, in plaintext.** Not
hashed, not encrypted, not elided — the literal string, in JSON. It does the
same in every saved plan file. `sensitive = true` does not change any of this:
it only stops the value being echoed in the CLI's own output.

That would be an ordinary risk in most products. It is a sharp one in this one,
because **tfstate and plan files are exactly the files this product asks you to
upload.** `cloudmap import` reads `terraform.tfstate` and `terraform show
-json`; the web import accepts them. A module that took the ingest token as a
variable would be a module that wrote a live credential into the file it then
invites you to hand to a SaaS — and into whatever holds your state: a GCS
bucket, a Terraform Cloud workspace, a colleague's laptop after a `plan -out`.

So the module never receives a token.

### What it receives instead

An **enrolment code**: single use, dead sixty minutes after it was minted, and
useless without the **stack nonce** minted beside it. Spending it is an atomic
compare-and-set on the server, so two racing redemptions produce exactly one
token; every refusal — spent, expired, unknown, wrong nonce — is the same `410`,
so a stolen code is not even an oracle for whether it is still live.

Both variables are `sensitive = true` **and `ephemeral = true`**. Ephemeral
input variables (Terraform 1.10+) are values Terraform is forbidden from
persisting: not to state, not to a saved plan, enforced by refusing to let them
reach anything that would persist them. The module therefore requires Terraform
**1.11**, because the only place an ephemeral value may legally land is a
*write-only argument*, and those arrived in 1.11.

### How the code reaches the job

```
  terraform apply                              the Cloud Run job, first execution
        |                                                |
        | secret_data_wo (write-only,                    | AccessSecretVersion
        |  never in state, never in a plan)              |  cloudmap-agent-enrolment
        v                                                v
   secret cloudmap-agent-enrolment ───────────────>  { code, stackNonce }
                                                         |
                                                         | POST …/enrol  { code, stackNonce }
   secret cloudmap-agent-token     <───────────────      | 200 { token }  (once; 410 after)
   (created empty by Terraform,       AddSecretVersion    v
    no version it ever owns)
```

**Two secrets, not two versions of one.** AWS Secrets Manager has staging
labels, so the AWS module can keep Terraform's envelope and the agent's token in
one secret under different labels. Secret Manager has no such thing: versions
are numbered, and the newest wins. If Terraform owned a version of the same
secret, its next refresh would find the agent's version in front of its own and
plan to write a spent envelope back over a working token on the next apply. One
writer per secret, no collision.

Neither secret is mounted as an environment variable. The job is given the two
secret *names*, and reads them through the Secret Manager API at run time, so a
crash dump or a `gcloud run jobs describe` cannot show a credential.

### Why the agent needs two Secret Manager roles and not one

`roles/secretmanager.secretAccessor` on the envelope lets the job read the code.
It does not let it keep what the code buys. Without
`roles/secretmanager.secretVersionAdder` on the token secret, the exchanged
token would die with the execution, every later run would present the same
already-spent code, and every later run would be refused with the same `410` — a
deployment that works exactly once and then fails for ever, silently, on a
schedule.

`secretVersionAdder` adds versions and can neither read nor destroy them, which
is why it is paired with an accessor on that secret rather than replaced by
`roles/secretmanager.admin`.

Both grants are on their own secrets, in their own resources, **below the
divider in [`iam.tf`](./iam.tf)** — never appended to the inventory roles. The
inventory grant is the artefact a security team reads before they let an agent
into their organization, and it must stay identical to what `cloudmap policy
gcp` prints. Appending to it here would make the printed document a lie.

---

## The two roles, and where they come from

```
roles/cloudasset.viewer   search and list CAI metadata in the scope
roles/browser             read the folder and project hierarchy, with names
```

They are not typed into this module. `roles.auto.tfvars.json` is **generated**
from `packages/cloudmap/src/policy/gcp.yaml` by
[`../../scripts/sync-gcp-roles.mjs`](../../scripts/sync-gcp-roles.mjs), and a
test in the engine fails when the generated file and the shipped document
disagree. One source, everywhere.

`roles/viewer` is never requested. It looks harmless next to the two above and
is not: it reads object metadata, table data and log entries across the whole
scope, which is the precise thing this product promises never to do.

If your organization's IAM is managed elsewhere, set `grant_roles_at_scope =
false` and hand `cloudmap policy gcp` to whoever owns that policy. The module
then creates the identity and outputs its email, and binds nothing at the scope.

---

## Where the image comes from

`agent_image` has **no default**, and the validation refuses anything not pinned
by digest.

That is deliberate, and it is the one thing in this module that is not finished.
The AWS module builds its Lambda bundle locally from the npm tarball, verifies
an integrity hash and never downloads a prebuilt artefact. A Cloud Run job has
no equivalent: it deploys bytes that somebody already published to a registry.
Until an image that holds the Google Cloud provider is published and signed,
there is nothing honest to put in a default — a floating tag would deploy
whatever that tag pointed at on the day of your apply, under a stack you had
already reviewed.

The image this project publishes, `ghcr.io/mihari-inc/cloudmap`, holds the
Kubernetes provider only and cannot run this job: build one from the npm
packages and pass its digest.

## What runs when

| Moment | What happens |
| --- | --- |
| `terraform apply` | `start_execution_token` changes, Cloud Run starts one execution. It enrols, discovers and pushes. |
| every `schedule_cron` (default 15 min) | Cloud Scheduler calls `jobs:run` as the trigger identity. The enrolment is done, so the job reads the token and discovers. |
| `terraform destroy` | Both secrets are destroyed with the stack. Nothing is pushed. |

The scheduler runs as its **own** service account whose only grant is
`roles/run.invoker` on that one job. The agent's identity never holds
`run.jobs.run`, so a compromised discovery run cannot re-trigger itself.

## Inputs worth knowing about

| Variable | Default | Notes |
| --- | --- | --- |
| `discovery_scope` | — | `organizations/<id>`, `folders/<id>` or `projects/<id>`. |
| `ingest_url` | — | Must end in `/v1/ingest/cloudmap`. |
| `agent_image` | — | Must be pinned by digest. See above. |
| `enrolment_code` | — | `sensitive`, `ephemeral`. Single use. |
| `stack_nonce` | — | `sensitive`, `ephemeral`. |
| `enrolment_version` | `1` | Bump by one to re-enrol. |
| `schedule_cron` | `*/15 * * * *` | Below five minutes the agent costs more in API calls than the map is worth. |
| `grant_roles_at_scope` | `true` | False when organization IAM lives elsewhere. |
| `timeout_seconds` | `3600` | Cloud Run jobs allow up to 24 h. |

## Re-enrolling

An enrolment code is spent. To point the stack at a new source, or to recover
after the token secret was deleted:

1. Generate a fresh stack link on the Install page.
2. `terraform apply` with the new `enrolment_code` / `stack_nonce` **and**
   `enrolment_version` bumped by one.

## Requirements

- Terraform **>= 1.11** (ephemeral variables 1.10, write-only arguments 1.11).
- Google provider **>= 6.14** (`secret_data_wo`).
- APIs enabled in `project_id`: `run`, `cloudscheduler`, `secretmanager`,
  `cloudasset`, `iam`.
- Credentials able to create a service account, a Cloud Run job, a scheduler job
  and two secrets — and, when `grant_roles_at_scope` is true, to bind roles at
  the scope you named.

## The things this module will not do

- It will not accept a token as a variable, an environment variable read by
  Terraform, or a file path Terraform reads. All three end up in state.
- It will not output a token, a code or a secret value.
- It will not widen the inventory grant. If discovery needs a new permission,
  that permission belongs in `packages/cloudmap/src/policy/gcp.yaml`, where it
  is reviewed once and printed everywhere.
