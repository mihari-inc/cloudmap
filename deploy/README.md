# `deploy/` — the deployable agent

Three ways to put a read-only cloud map agent in an AWS account, and one rule
they all obey.

| Shape | Use it when | Directory |
| --- | --- | --- |
| Terraform + Lambda | Default. Estates up to roughly 10k resources. | [`aws-lambda/`](./aws-lambda) |
| Terraform + Fargate | Above that, where a 900-second ceiling starts to bite. | [`aws-ecs/`](./aws-ecs) |
| CloudFormation quick-create | One click from the Install page, no Terraform in the building. **Not published yet** — see below. | [`aws-cloudformation/`](./aws-cloudformation) |

## Only two of the three are shippable today

The quick-create template can only be launched from a bucket someone hosts, and
Mihari has no AWS account to host one. Nothing is published to any bucket, so **the supported path is Terraform**, and the Install page's AWS
tab says so rather than offering a link that cannot work.

The release pipeline still builds, checksums and signs the Lambda zip on every
release, and prints its sha256 in the release notes.
[`aws-cloudformation/PUBLISHING.md`](./aws-cloudformation/PUBLISHING.md) records
what the buckets would have to be, and why — the short
version being that CloudFormation verifies neither signatures nor checksums when
it fetches the code object, so immutability is the only integrity control on
that path.

## The rule

**No deployment ever receives the ingest token.**

A Terraform input is written verbatim into tfstate and into every saved plan:
the very files this product invites you to upload to it. A CloudFormation
quick-create parameter travels in a query string, which lands in browser history,
in `Referer` headers, in corporate proxies, in the AWS console's own access logs,
in `DescribeStacks` output and in CloudTrail.

So what a deployment receives is a **single-use enrolment code** and the **stack
nonce** minted with it: worthless sixty minutes after they were made, worthless
after one exchange, and worthless apart. The agent trades the pair for the real
token on its first run, in a request body, over TLS, and stores what it gets back
in a Secrets Manager secret that only it can read.

`aws-lambda/README.md` makes the whole argument, including why the obvious
design is forbidden and why the agent's role needs two Secrets Manager actions
rather than one. Read that one first.

## What every shape has in common

- **[`bootstrap/index.mjs`](./bootstrap/index.mjs)** — the first thirty lines of
  the agent's life: find a token or enrol for one, keep the Ed25519 identity
  beside it, then run `cloudmap discover aws --scope account --push`. The Lambda
  uses it as its handler; the Fargate image uses it as its entrypoint.
- **One secret, two staging labels.** `CLOUDMAP_ENROLMENT` holds the envelope the
  deployment wrote; `AWSCURRENT` holds `{ token, seed }` and is written by the
  agent and by nothing else.
- **The IAM inventory policy is never forked.** The Terraform modules read it at
  plan time from `cloudmap policy aws`; the CloudFormation template embeds a
  copy that [`aws-cloudformation/sync-policy.mjs`](./aws-cloudformation/sync-policy.mjs)
  generates and the test suite refuses to let drift.
- **The first pass runs at deploy time.** Stack creation takes minutes and the
  schedule defaults to fifteen; nobody should watch an empty map in between.

## What none of them do

They do not read a data plane. No object contents, no database rows, no log
lines, no environment variables of your functions beyond what the inventory APIs
return. `cloudmap policy aws` prints the exact list, and the agent refuses to
start when the credentials it was given can write.
