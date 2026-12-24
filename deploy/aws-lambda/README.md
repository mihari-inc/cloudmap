# `deploy/aws-lambda` — the scheduled cloud map agent

A Terraform module that puts a read-only inventory agent in your account: one
Lambda on `nodejs22.x`, one EventBridge schedule, one IAM role derived from
`cloudmap policy aws`, and one Secrets Manager secret the agent fills in itself.

It discovers your estate and pushes a topology snapshot. It never reads a data
plane: no object contents, no database rows, no log lines. The policy it
attaches is the same document `cloudmap policy aws` prints, and you can diff the
two before you apply.

```sh
terraform init
terraform apply \
  -var 'ingest_url=https://<your-host>/v1/ingest/cloudmap' \
  -var 'enrolment_code=<from the Install page>' \
  -var 'stack_nonce=<from the Install page>'
```

The first discovery pass runs during that `apply`. You do not wait for the
schedule.

---

## Why there is no `ingest_token` variable, and never will be

This is the one design decision in the module worth arguing about, so here is
the argument in full.

**Terraform writes every input value into the state file, in plaintext.** Not
hashed, not encrypted, not elided — the literal string, in JSON. It does the
same in every saved plan file. `sensitive = true` does not change any of this:
it only stops the value being echoed in the CLI's own output. The HashiCorp
documentation says so plainly, and it has been true of every version of
Terraform there has ever been.

That would be an ordinary risk in most products. It is a sharp one in this one,
because **tfstate and plan files are exactly the files this product asks you to
upload.** `cloudmap import` reads `terraform.tfstate` and `terraform show
-json`; the web import accepts them; the whole IaC-first story is built on them.
A module that took the ingest token as a variable would be a module that wrote a
live credential into the file it then invites you to hand to a SaaS. It would
also be a credential sitting in whatever holds your state: an S3 bucket, a
Terraform Cloud workspace, a colleague's laptop after a `terraform plan -out`.

So the module never receives a token.

### What it receives instead

An **enrolment code**: 32 random bytes, single use, dead sixty minutes after it
was minted, and useless without the **stack nonce** minted beside it. Spending
it is an atomic `UPDATE … WHERE consumedAt IS NULL` on the server, so two racing
redemptions produce exactly one token; every refusal — spent, expired, unknown,
wrong nonce — is the same `410`, so a stolen code is not even an oracle for
whether it is still live.

Both variables are declared `sensitive = true` **and `ephemeral = true`**.
Ephemeral input variables (Terraform 1.10+) are values Terraform is forbidden
from persisting: they cannot be written to state, they cannot appear in a saved
plan, and Terraform enforces it by refusing to let them reach anything that
would persist them. The module therefore requires Terraform **1.11**, because
the only place an ephemeral value may legally land is a *write-only argument*,
and those arrived in 1.11.

### How the code reaches the Lambda

```
  terraform apply                          the Lambda, first invocation
        |                                            |
        | secret_string_wo  (write-only,             | GetSecretValue
        |  never in state, never in a plan)          |  stage CLOUDMAP_ENROLMENT
        v                                            v
   Secrets Manager secret  ─────────────────────>  { code, stackNonce }
   stage CLOUDMAP_ENROLMENT                          |
                                                     | POST …/enrol   { code, stackNonce }
   stage AWSCURRENT        <─────────────────────    | 200 { token }   (once; 410 after)
   { token, seed }            PutSecretValue         v
```

The secret is created **empty** — no `AWSCURRENT` version, so no value at all.
Terraform writes one version, under a *custom* staging label, carrying the
envelope and nothing else. The Lambda reads that label, spends the code at the
enrol route, and writes the token it gets back to `AWSCURRENT`. From that moment
the secret holds a credential that Terraform has never seen and cannot see.

The custom staging label is not decoration. If Terraform's version were
`AWSCURRENT`, the agent's own `PutSecretValue` would displace it, AWS would
eventually garbage-collect the unlabelled version, Terraform's next refresh
would find it missing and plan to recreate it — writing a spent enrolment
envelope over a working token on the next `apply`. Two writers, two labels, no
collision.

### Why the role needs two Secrets Manager actions and not one

```hcl
actions   = ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"]
resources = [aws_secretsmanager_secret.agent.arn]
```

`GetSecretValue` lets the Lambda read the envelope. It does not let it keep what
the envelope buys. Without `PutSecretValue`, the exchanged token would die with
the invocation, every later run would present the same already-spent code, and
every later run would be refused with the same `410` — a deployment that works
exactly once and then fails for ever, silently, on a schedule.

Both actions are scoped to that one secret ARN, and they live in **their own
policy**, separate from the inventory-read document. That separation is
deliberate: the inventory policy is the artefact a security team reads line by
line before they let an agent into their account, and it must stay byte-identical
to what `cloudmap policy aws` prints. Appending to it here would make the printed
document a lie. Grants that are not about reading inventory go somewhere else.

---

## Where the code comes from

The module builds the Lambda bundle **locally**, on the machine running
`terraform apply`, from the published npm tarball:

1. `build-bundle.mjs` runs as a `data "external"` program (a data source, so it
   runs at *refresh* time and the zip exists before the plan is built — a
   `local-exec` provisioner would run too late on the first apply).
2. It fetches the tarball with `npm pack`, or uses `agent_package_tarball` for an
   air-gapped build.
3. It hashes the bytes and compares them with `agent_package_integrity`. If you
   have not pinned that yet, it prints the value it observed and carries on; the
   `agent_package_integrity` output gives it to you so you can pin it. **Pin
   it.** An unpinned artefact is one that can change under a stack you have
   already reviewed.
4. Only then does it `npm install --ignore-scripts` and copy in the shared
   bootstrap as `index.mjs`.
5. It also runs `cloudmap policy aws` *from the bundle it just installed* and
   hands the document to `iam.tf`. The policy therefore has exactly one source in
   the world, and the role you attach can never drift from the agent you deployed.

The staged bundle is cached under `.build/`, keyed by the versions and the
bootstrap's own hash, so `terraform plan` does not reinstall it every time.

## What runs when

| Moment | What happens |
| --- | --- |
| `terraform apply` | `aws_lambda_invocation.first_run` invokes the Lambda synchronously with `{"RequestType":"Create"}`. It enrols, discovers and pushes before the apply returns. |
| every `schedule_minutes` (default 15) | EventBridge invokes it with `{"source":"schedule"}`. The enrolment is already done, so it reads the token from `AWSCURRENT` and discovers. |
| `terraform destroy` | The secret goes into its recovery window (`secret_recovery_days`, default 7). Nothing is pushed. |

`aws_lambda_invocation.result` is stored in state, so the handler returns counts
and statuses only — never the token it just exchanged.

## Re-enrolling

An enrolment code is spent. To point the stack at a new source, or to recover
after the secret was deleted:

1. Generate a fresh stack link on the Install page.
2. `terraform apply` with the new `enrolment_code` / `stack_nonce` **and**
   `enrolment_version` bumped by one.

The version counter exists because a write-only argument leaves nothing in state
for Terraform to compare against: it cannot tell that the code changed, so you
tell it.

## Inputs worth knowing about

| Variable | Default | Notes |
| --- | --- | --- |
| `ingest_url` | — | Must end in `/v1/ingest/cloudmap`. |
| `enrolment_code` | — | `sensitive`, `ephemeral`. 43 base64url characters. |
| `stack_nonce` | — | `sensitive`, `ephemeral`. 32 hex characters. |
| `schedule_minutes` | `15` | Floor of 5; below that the agent costs more in API calls than the map is worth. |
| `scope` | `account` | `self` discovers only what the role can already see. |
| `agent_package_integrity` | `""` | Pin it. The output tells you what to pin. |
| `invoke_on_apply` | `true` | Set false only if you want the first pass to wait for the schedule. |
| `timeout_seconds` | `900` | The Lambda maximum. Above ~10k resources, use `../aws-ecs`. |

## Requirements

- Terraform **>= 1.11** (ephemeral variables 1.10, write-only arguments 1.11).
- AWS provider **>= 5.90** (`secret_string_wo`).
- `node` and `npm` on the machine running `terraform`, to build the bundle.
- Credentials able to create an IAM role, a Lambda, an EventBridge rule, a log
  group and a Secrets Manager secret.

## The things this module will not do

- It will not accept a token as a variable, an environment variable read by
  Terraform, or a file path Terraform reads. All three end up in state.
- It will not output a token, a code or a secret value. `sensitive = true` on an
  output hides it from the console and from nothing else.
- It will not widen the inventory policy. If discovery needs a new permission,
  that permission belongs in `packages/cloudmap/src/policy/aws.json`, where it is
  reviewed once and printed everywhere.

---

## The released zip, and why this module ignores it

Every release also publishes a packed Lambda bundle —
`cloudmap-agent-<version>.zip`, its `sha256` and a cosign signature — built by
[`pack-artefact.mjs`](./pack-artefact.mjs) from the same staged tree
`build-bundle.mjs` produces. **This module never downloads it.** It builds from
the npm tarball for the reasons at the top of `build-bundle.mjs`: a tarball is
an artefact your own supply chain already watches, covered by npm provenance,
with an `integrity` you can pin in a pull request.

The zip exists for the CloudFormation quick-create path, which has no build step
and can only point at bytes somebody published. That path is blocked on
an AWS account Mihari does not have, and nothing is published to a bucket today —
[`../aws-cloudformation/PUBLISHING.md`](../aws-cloudformation/PUBLISHING.md)
records what the buckets must be when it is unblocked, and why immutability is
the only integrity control available there.
