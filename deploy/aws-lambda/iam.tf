# SPDX-License-Identifier: MIT
#
# The agent's role: read the estate, write one secret, write its own logs.
#
# The inventory half of it is NOT WRITTEN HERE. It is `cloudmap policy aws`
# verbatim - the same bytes the CLI prints and the same bytes the engine ships
# as src/policy/aws.json - captured by build-bundle.mjs from the bundle that is
# about to be deployed. A forked copy in this file would drift the first time a
# service was added to the discoverer, and the customer would find out through a
# `denied` coverage row weeks later.

data "aws_iam_policy_document" "assume_role" {
  statement {
    sid     = "CloudmapAgentAssumedByLambda"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "agent" {
  name               = "${var.name}-role"
  description        = "Read-only inventory access for the Mihari cloud map agent."
  assume_role_policy = data.aws_iam_policy_document.assume_role.json
  tags               = var.tags
}

# `cloudmap policy aws`, unmodified. Attached as a customer-managed inline
# policy and never as AWS ReadOnlyAccess, which grants data-plane reads this
# agent has no use for.
resource "aws_iam_role_policy" "inventory_read" {
  name   = "${var.name}-inventory-read"
  role   = aws_iam_role.agent.id
  policy = data.external.bundle.result.policy_json
}

# THE CREDENTIAL STORE. Two actions, one resource, its own statement.
#
# GetSecretValue alone is not enough and that is the whole point: the Lambda
# READS the enrolment envelope Terraform left for it, spends it at the enrol
# route, and must then STORE what came back. Without PutSecretValue the token
# would be lost the instant the invocation ended, and every later run would
# present the same already-spent code and be refused for ever.
#
# It is a separate policy from the inventory read, and not two more actions
# appended to it, because the two grants answer different questions and are
# reviewed by different people. The inventory policy is the one a security team
# reads line by line before they let an agent into their account; it must stay
# byte-identical to the published document, which means nothing may ever be
# added to it here.
data "aws_iam_policy_document" "agent_secret" {
  statement {
    sid    = "CloudmapAgentCredentialStore"
    effect = "Allow"

    actions = [
      "secretsmanager:GetSecretValue",
      "secretsmanager:PutSecretValue",
    ]

    resources = [aws_secretsmanager_secret.agent.arn]
  }
}

resource "aws_iam_role_policy" "agent_secret" {
  name   = "${var.name}-credential-store"
  role   = aws_iam_role.agent.id
  policy = data.aws_iam_policy_document.agent_secret.json
}

# Scoped to this function's own log group rather than the AWS-managed
# AWSLambdaBasicExecutionRole, which grants log writes account-wide.
data "aws_iam_policy_document" "logs" {
  statement {
    sid    = "CloudmapAgentOwnLogs"
    effect = "Allow"

    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]

    resources = ["${aws_cloudwatch_log_group.agent.arn}:*"]
  }
}

resource "aws_iam_role_policy" "logs" {
  name   = "${var.name}-logs"
  role   = aws_iam_role.agent.id
  policy = data.aws_iam_policy_document.logs.json
}

# Only when the discovery provider is told to assume a different role, which is
# how an organisation runs one agent across many accounts.
data "aws_iam_policy_document" "assume_discovery_role" {
  count = var.role_arn == "" ? 0 : 1

  statement {
    sid       = "CloudmapAgentAssumesDiscoveryRole"
    effect    = "Allow"
    actions   = ["sts:AssumeRole"]
    resources = [var.role_arn]
  }
}

resource "aws_iam_role_policy" "assume_discovery_role" {
  count = var.role_arn == "" ? 0 : 1

  name   = "${var.name}-assume-discovery-role"
  role   = aws_iam_role.agent.id
  policy = data.aws_iam_policy_document.assume_discovery_role[0].json
}
