# SPDX-License-Identifier: MIT
#
# The deployable cloud map agent: one Lambda, one schedule, one secret.
#
# The design decision this file exists to enforce is documented at length in
# README.md, and in one line it is this: the raw ingest token is never an input
# to this module, because every input Terraform receives is written verbatim
# into tfstate and into every saved plan. The module takes a single-use
# enrolment code instead, hands it to the Lambda through a write-only argument
# that state never sees, and the Lambda trades it for the token itself.

terraform {
  # 1.10 brought `ephemeral` input variables; 1.11 brought the write-only
  # resource arguments that are the only place an ephemeral value may land.
  # This module needs both, so 1.11 is the floor.
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source = "hashicorp/aws"
      # 5.90 is where `secret_string_wo` arrived on the Secrets Manager version.
      version = ">= 5.90, < 7.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = ">= 2.4"
    }
    external = {
      source  = "hashicorp/external"
      version = ">= 2.3"
    }
  }
}

locals {
  build_dir = var.build_dir == "" ? "${path.module}/.build" : var.build_dir

  # A CUSTOM staging label, deliberately never AWSCURRENT. The Lambda writes the
  # exchanged token to AWSCURRENT; keeping the enrolment envelope on its own
  # label means the two writers never displace each other, and AWS never
  # garbage-collects the version Terraform owns.
  enrolment_stage = "CLOUDMAP_ENROLMENT"

  schedule_expression = "rate(${var.schedule_minutes} minutes)"

  environment = merge(
    {
      CLOUDMAP_INGEST_URL = var.ingest_url
      CLOUDMAP_SECRET_ARN = aws_secretsmanager_secret.agent.arn
      CLOUDMAP_SCOPE      = var.scope
    },
    var.regions == "" ? {} : { CLOUDMAP_REGIONS = var.regions },
    var.role_arn == "" ? {} : { CLOUDMAP_ROLE_ARN = var.role_arn },
    var.scope_name == "" ? {} : { CLOUDMAP_SCOPE_NAME = var.scope_name },
    var.accept_excess_permissions ? { CLOUDMAP_ACCEPT_EXCESS_PERMISSIONS = "true" } : {},
  )
}

# Builds the bundle from the npm tarball and verifies its integrity before a
# byte of it is installed. It also returns `cloudmap policy aws` verbatim, which
# is what iam.tf attaches: the policy has exactly one source, the engine's own
# src/policy/aws.json, and this module never carries a copy of it.
data "external" "bundle" {
  program = ["node", "${path.module}/build-bundle.mjs"]

  query = {
    version     = var.agent_package_version
    integrity   = var.agent_package_integrity
    tarball     = var.agent_package_tarball
    aws_version = var.aws_package_version
    sdk_version = var.sdk_package_version
    bootstrap   = "${path.module}/../bootstrap/index.mjs"
    build_dir   = local.build_dir
  }
}

data "archive_file" "bundle" {
  type        = "zip"
  source_dir  = data.external.bundle.result.dir
  output_path = "${local.build_dir}/cloudmap-agent.zip"
}

# Created EMPTY: no AWSCURRENT version, and therefore no token. Terraform never
# writes a token here, because Terraform is never given one.
resource "aws_secretsmanager_secret" "agent" {
  name                    = "${var.name}/credentials"
  description             = "Ingest token and agent signing key, written by the cloud map agent itself."
  kms_key_id              = var.kms_key_id == "" ? null : var.kms_key_id
  recovery_window_in_days = var.secret_recovery_days
  tags                    = var.tags
}

# The one place the ephemeral pair is allowed to go.
#
# `secret_string_wo` is a WRITE-ONLY argument: Terraform sends it to the API and
# then forgets it. It is absent from state, absent from a saved plan and absent
# from `terraform show`. That is why `enrolment_code` can be `ephemeral` at all,
# and it is why a plan file from this module can be handed to a colleague.
resource "aws_secretsmanager_secret_version" "enrolment" {
  secret_id                = aws_secretsmanager_secret.agent.id
  secret_string_wo         = jsonencode({ code = var.enrolment_code, stackNonce = var.stack_nonce })
  secret_string_wo_version = var.enrolment_version
  version_stages           = [local.enrolment_stage]
}

resource "aws_cloudwatch_log_group" "agent" {
  name              = "/aws/lambda/${var.name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

resource "aws_lambda_function" "agent" {
  function_name = var.name
  description   = "Reads this account's inventory and pushes a cloud map snapshot to Mihari."
  role          = aws_iam_role.agent.arn
  runtime       = "nodejs22.x"
  handler       = "index.handler"
  architectures = ["arm64"]

  filename         = data.archive_file.bundle.output_path
  source_code_hash = data.archive_file.bundle.output_base64sha256

  memory_size = var.memory_size
  timeout     = var.timeout_seconds
  tags        = var.tags

  # NOTHING SECRET IS IN HERE. Lambda environment variables are stored in state
  # and readable with `lambda:GetFunctionConfiguration`; the ARN of the secret is
  # not a credential, and the credential itself is fetched at run time.
  environment {
    variables = local.environment
  }

  depends_on = [aws_cloudwatch_log_group.agent]
}

resource "aws_cloudwatch_event_rule" "schedule" {
  name                = "${var.name}-schedule"
  description         = "Runs the cloud map agent every ${var.schedule_minutes} minutes."
  schedule_expression = local.schedule_expression
  tags                = var.tags
}

resource "aws_cloudwatch_event_target" "schedule" {
  rule      = aws_cloudwatch_event_rule.schedule.name
  target_id = "${var.name}-lambda"
  arn       = aws_lambda_function.agent.arn
  input     = jsonencode({ source = "schedule" })
}

resource "aws_lambda_permission" "schedule" {
  statement_id  = "${var.name}-allow-eventbridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.agent.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.schedule.arn
}

# THE FIRST RUN IS FIRED HERE, AT APPLY TIME.
#
# Creating the role, the function, the secret and the schedule takes minutes;
# the schedule then waits another fifteen. A customer who has just run a
# successful `apply` must not open the product and find an empty map, so the
# agent is invoked once, synchronously, as part of the apply that created it.
#
# `result` is stored in state, so the handler is written to return counts and
# statuses only - never the token it just exchanged.
resource "aws_lambda_invocation" "first_run" {
  count = var.invoke_on_apply ? 1 : 0

  function_name = aws_lambda_function.agent.function_name
  input         = jsonencode({ RequestType = "Create", source = "terraform" })

  # Re-runs when the enrolment is replaced or the bundle changes, and at no
  # other time: a discovery pass costs real API calls.
  triggers = {
    enrolment = aws_secretsmanager_secret_version.enrolment.version_id
    bundle    = data.external.bundle.result.integrity
  }

  depends_on = [
    aws_iam_role_policy.inventory_read,
    aws_iam_role_policy.agent_secret,
    aws_cloudwatch_log_group.agent,
  ]
}
