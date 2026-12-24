# SPDX-License-Identifier: MIT
#
# Three roles, because Fargate separates three jobs that Lambda merges into one:
# the EXECUTION role pulls the image and writes the log stream, the TASK role is
# what the agent's own code runs as, and the EVENTS role is what EventBridge
# assumes to start the task.
#
# The inventory half of the task role is NOT WRITTEN HERE. It is `cloudmap
# policy aws` verbatim, fetched by ../policy/print-policy.mjs. A forked copy in
# a Terraform module drifts the first time a service is added to the discoverer.

data "aws_iam_policy_document" "assume_tasks" {
  statement {
    sid     = "CloudmapAgentAssumedByEcsTasks"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  name               = "${var.name}-execution"
  description        = "Pulls the agent image and opens its log stream."
  assume_role_policy = data.aws_iam_policy_document.assume_tasks.json
  tags               = var.tags
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "task" {
  name               = "${var.name}-task"
  description        = "Read-only inventory access for the Mihari cloud map agent."
  assume_role_policy = data.aws_iam_policy_document.assume_tasks.json
  tags               = var.tags
}

# `cloudmap policy aws`, unmodified.
resource "aws_iam_role_policy" "inventory_read" {
  name   = "${var.name}-inventory-read"
  role   = aws_iam_role.task.id
  policy = data.external.policy.result.policy_json
}

# THE CREDENTIAL STORE. Two actions, one resource, its own statement.
#
# GetSecretValue alone reads the enrolment envelope but cannot store what the
# exchange returns, so every run would present the same already-spent code and
# be refused for ever. PutSecretValue is what makes the enrolment stick.
#
# It is separate from the inventory policy because that document must stay
# byte-identical to the published one: nothing may ever be appended to it here.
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
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.agent_secret.json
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
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.assume_discovery_role[0].json
}

data "aws_iam_policy_document" "assume_events" {
  statement {
    sid     = "CloudmapScheduleAssumedByEventBridge"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "events" {
  name               = "${var.name}-events"
  description        = "Lets the EventBridge rule start the agent task, and nothing else."
  assume_role_policy = data.aws_iam_policy_document.assume_events.json
  tags               = var.tags
}

# `iam:PassRole` is scoped to the two roles this module created, not to `*`:
# an unscoped PassRole lets whoever can edit the rule start a task as any role
# in the account.
data "aws_iam_policy_document" "events" {
  statement {
    sid       = "CloudmapScheduleRunsTheAgentTask"
    effect    = "Allow"
    actions   = ["ecs:RunTask"]
    resources = ["${replace(aws_ecs_task_definition.agent.arn, "/:\\d+$/", "")}:*"]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [local.cluster_arn]
    }
  }

  statement {
    sid       = "CloudmapSchedulePassesTheTaskRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.task.arn, aws_iam_role.execution.arn]
  }
}

resource "aws_iam_role_policy" "events" {
  name   = "${var.name}-run-task"
  role   = aws_iam_role.events.id
  policy = data.aws_iam_policy_document.events.json
}
