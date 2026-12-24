# @mihari/cloudmap-aws

AWS discovery provider for [`@mihari/cloudmap`](https://github.com/mihari-inc/cloudmap).

It reads an AWS estate and returns a `cloudmap.snapshot/v1` snapshot: seventeen
AWS APIs, the relationship rules derived from Workload Discovery on AWS, and one
`unknown` node for every other tagged ARN so a partial map says so instead of
looking complete.

- ESM-only, Node `>=22.19`.
- Never imported by a CommonJS worker: the AWS SDK clients are confined here.
- Use it through `npx @mihari/cloudmap-cli` — do not run the bare `npx cloudmap`,
  that is an unrelated package.

## Credentials

**There is no way to give this package a credential, and that is deliberate.**
It uses the ambient credential chain of the process it runs in — an EC2 instance
profile, IRSA, EKS Pod Identity, an ECS task role, a Lambda execution role, or a
local named profile. Passing `accessKeyId`, `secretAccessKey`, `sessionToken` or
`credentials` through its API raises `E_AWS_STATIC_CREDENTIALS`.

The optional `sts:AssumeRole` hop takes a role ARN and a *source* for the
ExternalId — `CLOUDMAP_EXTERNAL_ID`, `--external-id-file` or
`--external-id-stdin` — never an inline command-line value, which would land in
the process table and the shell history.

## Permissions

`cloudmap policy aws` prints the least-privilege policy: 87 enumerated inventory
read actions on `*` with no service wildcard, `apigateway:GET` scoped to the
inventory ARNs (a wildcard there would also authorise
`GET /apikeys?includeValues=true`), an optional `account:ListRegions` statement,
and the self-check trio scoped to the caller's own role.

That policy is the engine's `policies.aws` data, and `policy()` re-exports it
rather than restating it. `src/api/policy-coverage.test.ts` compares the
operation catalogue with it **in both directions**, so a new API call without a
policy line and a policy line without a caller both fail CI.

`SecurityAudit` is the documented managed alternative; `ReadOnlyAccess` is
refused, because it grants data-plane reads (`s3:GetObject`, `sqs:ReceiveMessage`,
`lambda:GetFunction`) this provider must never hold.

## Partial results

`AccessDenied`, throttling exhaustion, a timeout and a truncation are `Coverage`
rows, never exceptions. A scan that could not read RDS returns everything else
plus a visible `partial` signal. Pagination follows the plan each operation
declares, retries use full-jitter backoff (five attempts, 1 s throttling base,
20 s ceiling), and the region loop is bounded and resumable through
`maxRegions` / `resumeAfter`.

## Environment variables

`lambda:GetFunctionConfiguration` and `ecs:DescribeTaskDefinition` return
plaintext environment variables. Values are compared in memory against the ARN
index and discarded; only the **names** survive, as the node's `envNames`. Pass
`envHeuristic: false` to skip both calls entirely, at the cost of the inferred
`depends_on` edges.

## Testing

Every test replays recorded fixtures through the `AwsApi` port. No test opens a
socket, reads `~/.aws` or needs an account.

Mihari Cloudmap — not affiliated with AWS Cloud Map.

Licence: MIT. The files that apply the relationship rules of Workload Discovery on AWS stay
under Apache-2.0 — see `NOTICE` and `THIRD_PARTY_LICENSES.md`.
