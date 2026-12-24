# `deploy/aws-cloudformation` — the quick-create stack

One click from the Install page: `quick-create.yaml` builds the same read-only
agent as [`../aws-lambda`](../aws-lambda) for an account with no Terraform in it.

> **Not published yet.** The template and the agent zip need a bucket Mihari
> owns, and there is none. Until there is, this directory is a reviewed, tested
> template that nothing serves, the Install page's AWS tab says quick-create is
> unavailable, and the supported path is [`../aws-lambda`](../aws-lambda).
> [`PUBLISHING.md`](./PUBLISHING.md) has the bucket requirements and the reason
> they are that strict.

## The link

A quick-create link is a console URL carrying the template location and the
parameter values:

```
https://console.aws.amazon.com/cloudformation/home?region=<region>#/stacks/create/review
  ?templateURL=https://<bucket>.s3.<region>.amazonaws.com/quick-create.yaml
  &stackName=cloudmap-agent
  &param_IngestUrl=https://<your-host>/v1/ingest/cloudmap
  &param_AgentBucket=<bucket>
  &param_AgentObjectKey=agent/0.1.0/cloudmap-agent.zip
  &param_AgentObjectVersion=<version id>
  &param_EnrolmentCode=<single-use code>
  &param_StackNonce=<nonce>
```

**Those last two are in a query string, and that is exactly why they are not the
token.** A query string lands in browser history, in `Referer` headers, in
corporate proxies, in the AWS console's own access logs, in `DescribeStacks`
output and in CloudTrail. What is exposed there is single-use, expires in sixty
minutes, is useless without its partner, and is refused with a `410` the second
time anyone tries it. The real credential is fetched by the Lambda, from the
enrol route, in a request body, over TLS, and stored in a secret only the
agent's role can read.

`EnrolmentCode` and `StackNonce` are both `NoEcho: true`, so the console and
`DescribeStacks` render them as `****` once the stack exists.

**No parameter in this template carries an ingest token. There is no parameter
that could:** the test suite greps every file under `deploy/` for the token
prefix and for any parameter, variable or output named like a credential, and
fails the build on a hit.

The full argument, including why the agent's role needs two Secrets Manager
actions rather than one, is in
[`../aws-lambda/README.md`](../aws-lambda/README.md).

## The artefact is pinned

`Code.S3ObjectVersion` is a **required** parameter with no default. An S3 object
without a version id is code that can change under a stack that has already been
reviewed and approved; with one, the bytes CloudFormation deploys are the bytes
someone signed off. The Install page fills it in from the current release.

## The first run

`FirstRun` is an `AWS::CloudFormation::CustomResource` whose `ServiceToken` is
the agent function itself. CloudFormation invokes it with
`{"RequestType": "Create", …}` during stack creation and waits for it to answer
on the pre-signed URL it supplies. So the map has data before the stack reaches
CREATE_COMPLETE, rather than fifteen minutes later.

The handler answers **FAILED only when the enrolment fails**. That means the
stack can never work — the code was spent, expired, or presented with the wrong
nonce — and a rollback is honest, because the fix is a fresh link. A discovery
that merely comes back `partial` is a normal outcome and must not roll back a
working install.

A `Delete` is answered `SUCCESS` immediately without running anything.

## The inventory policy is generated, not copied

The Terraform modules read `cloudmap policy aws` at plan time, so they cannot
drift. A CloudFormation template is static YAML clicked from a link: there is no
plan step, so the document has to be *in* the file.

It is therefore generated, between two markers:

```sh
node deploy/aws-cloudformation/sync-policy.mjs          # rewrite it
node deploy/aws-cloudformation/sync-policy.mjs --check  # fail if it drifted
```

The test suite runs `--check`. The embedded copy cannot diverge from
`packages/cloudmap/src/policy/aws.json` without turning the build red.

## No short tags

The template uses `Ref:` and `Fn::GetAtt:` rather than `!Ref` and `!GetAtt`.
Short tags are CloudFormation-specific YAML tags that a plain parser refuses;
the long form means any reviewer's linter, and the project's own tests, can read
the file.

## Rolling it out across an organisation — StackSets

One stack per account, driven from the management account or a delegated
administrator. **Every account needs its own enrolment code**: a code is
single-use, so one code shared across twenty accounts enrols exactly one of them
and leaves nineteen failing with a `410`.

Mint one source and one code per account on the Install page, then:

```sh
# 1. The StackSet itself, with service-managed permissions.
aws cloudformation create-stack-set \
  --stack-set-name cloudmap-agent \
  --template-body file://quick-create.yaml \
  --permission-model SERVICE_MANAGED \
  --auto-deployment Enabled=true,RetainStacksOnAccountRemoval=false \
  --capabilities CAPABILITY_IAM \
  --parameters \
      ParameterKey=IngestUrl,ParameterValue=https://<your-host>/v1/ingest/cloudmap \
      ParameterKey=AgentBucket,ParameterValue=<bucket> \
      ParameterKey=AgentObjectKey,ParameterValue=agent/0.1.0/cloudmap-agent.zip \
      ParameterKey=AgentObjectVersion,ParameterValue=<version id>

# 2. One instance per account, each with its own code. Repeat per account.
aws cloudformation create-stack-instances \
  --stack-set-name cloudmap-agent \
  --deployment-targets Accounts=<account-id> \
  --regions <region> \
  --parameter-overrides \
      ParameterKey=EnrolmentCode,ParameterValue=<code for that account> \
      ParameterKey=StackNonce,ParameterValue=<nonce for that account>
```

Notes that matter:

- **Codes expire in sixty minutes.** Mint them shortly before the rollout, and
  in batches you can actually deploy inside the hour. A stack whose code expired
  rolls back; re-run `create-stack-instances` for that account with a fresh one.
- **One region per account.** The agent discovers every enabled region from
  wherever it runs; a second instance in a second region would be a second agent
  pushing the same estate.
- `--capabilities CAPABILITY_IAM` is required: the template creates a role.
- The bundle in `AgentBucket` must be readable from every target account, and it
  must exist in the region each instance is deployed to. S3 objects are regional;
  a cross-region `Code.S3Bucket` is rejected by Lambda.
- Parameter overrides are per stack instance, which is the only reason this works
  at all: everything shared lives on the StackSet, and only the one-per-account
  credential is overridden.
