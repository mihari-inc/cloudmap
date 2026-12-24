# `deploy/azure-container-apps-job` — the scheduled cloud map agent on Azure

A Terraform module that puts a read-only inventory agent in your tenant: one
Azure Container Apps **job** on a cron schedule, one user-assigned managed
identity, one `Reader` role assignment at the scope you choose, and one Key
Vault secret the agent fills in itself.

It discovers your estate through Azure Resource Graph and pushes a topology
snapshot. It never reads a data plane: no blob contents, no database rows, no
queue messages, no Key Vault secret values. The role it assigns is the built-in
`Reader` role — the same one `cloudmap policy azure` prints — and you can diff
the two before you apply.

```sh
terraform init
terraform apply \
  -var 'ingest_url=https://<your-host>/v1/ingest/cloudmap' \
  -var 'scope_id=/subscriptions/<subscription-guid>' \
  -var 'agent_image=<registry>/cloudmap-agent:<digest>' \
  -var 'enrolment_code=<from the Install page>' \
  -var 'stack_nonce=<from the Install page>'
```

The first discovery pass runs during that `apply`. You do not wait for the
schedule.

---

## Why there is no `ingest_token` variable, and never will be

This module follows the same rule as
[`deploy/aws-lambda`](../aws-lambda/README.md), for the same reason, and the
reason is worth repeating rather than cross-referencing.

**Terraform writes every input value into the state file, in plaintext.** Not
hashed, not encrypted, not elided — the literal string, in JSON. It does the
same in every saved plan file. `sensitive = true` does not change any of this:
it only stops the value being echoed in the CLI's own output.

That would be an ordinary risk in most products. It is a sharp one in this one,
because **tfstate and plan files are exactly the files this product asks you to
upload.** `cloudmap import` reads `terraform.tfstate` and `terraform show
-json`; the web import accepts them; the whole IaC-first story is built on them.
A module that took the ingest token as a variable would be a module that wrote a
live credential into the file it then invites you to hand to a SaaS. It would
also be a credential sitting in whatever holds your state: a storage account, a
Terraform Cloud workspace, a colleague's laptop after a `terraform plan -out`.

So the module never receives a token.

### What it receives instead

An **enrolment code**: single use, dead sixty minutes after it was minted, and
useless without the **stack nonce** minted beside it. Spending it is an atomic
exchange on the server, so two racing redemptions produce exactly one token;
every refusal — spent, expired, unknown, wrong nonce — is the same `410`, so a
stolen code is not even an oracle for whether it is still live.

Both variables are declared `sensitive = true` **and `ephemeral = true`**.
Ephemeral input variables (Terraform 1.10+) are values Terraform is forbidden
from persisting: they cannot be written to state, they cannot appear in a saved
plan, and Terraform enforces it by refusing to let them reach anything that
would persist them. The module therefore requires Terraform **1.11**, because
the only place an ephemeral value may legally land is a *write-only argument*,
and those arrived in 1.11.

### How the code reaches the job

```
  terraform apply                          the job, first run
        |                                            |
        | value_wo  (write-only, never in            | GET secret
        |  state, never in a saved plan)             |  cloudmap-enrolment
        v                                            v
   Key Vault secret  ────────────────────────────>  { code, stackNonce }
   cloudmap-enrolment                                |
                                                     | POST …/enrol  { code, stackNonce }
   Key Vault secret  <────────────────────────────   | 200 { token }  (once; 410 after)
   cloudmap-token             SET                    v
```

The token secret is created **empty**, with no value at all, and only the
agent's own identity can set it. If the apply is replayed, the write-only
argument writes the enrolment pair again but the exchange has already been
spent, so the second attempt gets a `410` and the agent keeps the token it has.

Bump `enrolment_version` when you re-enrol with a fresh code: a write-only
argument carries no value in state, so Terraform cannot see that the code
changed, and that counter is how you tell it to write the new one.

## What it grants, and where

`role_definition_name` defaults to `Reader` and should stay there. What you
choose is the **scope**:

| `scope_id` | What gets mapped |
| --- | --- |
| `/providers/Microsoft.Management/managementGroups/<id>` | every subscription under that management group |
| `/subscriptions/<guid>` | one subscription |
| `/subscriptions/<guid>/resourceGroups/<name>` | one resource group |

The scope, not the role, is what limits the blast radius. The module prints the
assignment in the plan, so the grant is visible before it is made.

## What you must pin yourself

`agent_image` has **no default**. The module will not fetch an image from a
registry it chose for you, and this repository ships no pinned digest for one:
you supply the image reference — ideally by digest, not by tag — from a registry
you control. `terraform plan` shows exactly which image the job will run.

## Cost shape

A Container Apps job in `Consumption` mode bills for the seconds it runs. A
discovery pass over a few thousand resources is a matter of seconds, and the
default schedule is every 15 minutes, so the steady-state cost is dominated by
the Log Analytics workspace, not the compute.

## Files

| File | What it holds |
| --- | --- |
| `variables.tf` | inputs, and the validation that keeps the bad ones out |
| `main.tf` | identity, role assignment, Key Vault, the job and its schedule |
| `outputs.tf` | addresses only — never a credential |
