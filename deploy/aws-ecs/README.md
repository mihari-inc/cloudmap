# `deploy/aws-ecs` — the scheduled Fargate agent

The same agent as [`../aws-lambda`](../aws-lambda), on compute with no
fifteen-minute ceiling. Use it above roughly **10 000 resources**.

## Why a second module exists

A Lambda is capped at 900 seconds and 10 GB, and both of those are hard. A full
account pass over a large estate is thousands of paginated API calls, and the
whole estate is held in memory while the graph is built. Somewhere above ten
thousand resources the pass stops fitting, and the failure mode is bad: the
function is killed mid-push, the snapshot is never completed, and the map goes
stale without anything obviously breaking.

A Fargate task has neither limit. At an hourly cadence it costs cents a day.

Everything else is identical — the same `bootstrap/index.mjs`, the same
single-use enrolment exchange, the same one secret with two staging labels, the
same two-action Secrets Manager statement scoped to that one ARN. **The argument
for all of it is in [`../aws-lambda/README.md`](../aws-lambda/README.md); read
that first.** In particular: there is no `ingest_token` variable here either,
and for the same reason.

## Deploying

Build and push the image first. The build context is `deploy/`, because the
image and the Lambda bundle share one bootstrap:

```sh
docker build -f aws-ecs/Dockerfile -t <registry>/cloudmap-agent:0.1.0 .
docker push <registry>/cloudmap-agent:0.1.0
```

Then:

```sh
terraform init
terraform apply \
  -var 'ingest_url=https://<your-host>/v1/ingest/cloudmap' \
  -var 'image=<registry>/cloudmap-agent:0.1.0' \
  -var 'subnet_ids=["subnet-aaa","subnet-bbb"]' \
  -var 'enrolment_code=<from the Install page>' \
  -var 'stack_nonce=<from the Install page>'
```

The subnets need a route to the ingest URL and to the AWS APIs — a NAT gateway,
or VPC endpoints for Secrets Manager, ECR, CloudWatch Logs and every service
being discovered. `assign_public_ip = true` works in a public subnet if you have
neither.

## The first run

ECS has no equivalent of `aws_lambda_invocation`: no resource runs a task once
during an apply and waits for it. Rather than hide an AWS CLI call inside a
provisioner — which would make the module depend on a binary it never declared,
and fail the apply on any machine that lacks it — the module **prints the
command**:

```sh
terraform output -raw first_run_command
```

Run it once after `apply` and the map fills in immediately. Otherwise the first
pass happens at the first tick of the schedule, an hour later by default.

## Why there is no `secrets` block on the container

ECS can inject a Secrets Manager value straight into an environment variable.
It is the wrong tool here, and the reason is the same one that makes the IAM
statement two actions instead of one: injection happens once, at task start, so
the container could *read* a token but could never *write* the one it exchanges.
The enrolment would never stick. The bootstrap talks to Secrets Manager itself.

## What is different from the Lambda module

| | `aws-lambda` | `aws-ecs` |
| --- | --- | --- |
| `schedule_minutes` default | 15 | 60 — a pass over a large estate is minutes of API calls, and a quarter-hour cadence buys throttling |
| Artefact | zip built locally from the npm tarball, integrity-checked | container image you build and push |
| Inventory policy source | `cloudmap policy aws`, run from the bundle being deployed | `cloudmap policy aws`, run by `../policy/print-policy.mjs` |
| First pass | fired by `aws_lambda_invocation` during apply | one printed `aws ecs run-task` |
| Roles | one | three: execution (pull + log), task (the agent), events (starts the task) |

`iam:PassRole` on the events role is scoped to the two roles this module
created. An unscoped `PassRole` would let anyone who can edit the schedule start
a task as any role in the account.

## Requirements

- Terraform **>= 1.11**, AWS provider **>= 5.90**.
- `node` on the machine running `terraform` (to print the policy), `docker` to
  build the image.
- A VPC with subnets that can reach the ingest URL and the AWS APIs.
