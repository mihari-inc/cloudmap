# SPDX-License-Identifier: MIT
#
# The scheduled Fargate agent: the same bootstrap, the same enrolment exchange
# and the same one-secret credential store as deploy/aws-lambda, on compute that
# is not capped at fifteen minutes and 10 GB.
#
# WHEN TO PREFER IT. Above roughly ten thousand resources a full pass stops
# fitting comfortably inside a Lambda: the 900-second ceiling is hard, and the
# whole estate is held in memory while the graph is built. A Fargate task has no
# such ceiling and costs cents per run at this cadence.

terraform {
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source = "hashicorp/aws"
      # 5.90 is where `secret_string_wo` arrived on the Secrets Manager version.
      version = ">= 5.90, < 7.0"
    }
    external = {
      source  = "hashicorp/external"
      version = ">= 2.3"
    }
  }
}

locals {
  build_dir = var.build_dir == "" ? "${path.module}/.build" : var.build_dir

  # Same custom staging label as the Lambda module, and for the same reason: the
  # agent writes its token to AWSCURRENT, so the envelope Terraform owns must
  # live somewhere the agent's writes never displace.
  enrolment_stage = "CLOUDMAP_ENROLMENT"

  cluster_arn         = var.cluster_arn == "" ? aws_ecs_cluster.agent[0].arn : var.cluster_arn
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

# `cloudmap policy aws`, printed by the CLI rather than copied into this module.
# There is one source for that document and a Terraform module is not allowed to
# become a second one.
data "external" "policy" {
  program = ["node", "${path.module}/../policy/print-policy.mjs"]

  query = {
    version   = var.agent_package_version
    build_dir = local.build_dir
  }
}

resource "aws_ecs_cluster" "agent" {
  count = var.cluster_arn == "" ? 1 : 0

  name = var.name
  tags = var.tags
}

# Created EMPTY, exactly as in the Lambda module: no AWSCURRENT version and
# therefore no token, because Terraform is never given one.
resource "aws_secretsmanager_secret" "agent" {
  name                    = "${var.name}/credentials"
  description             = "Ingest token and agent signing key, written by the cloud map agent itself."
  kms_key_id              = var.kms_key_id == "" ? null : var.kms_key_id
  recovery_window_in_days = var.secret_recovery_days
  tags                    = var.tags
}

# The one place the ephemeral pair is allowed to go. `secret_string_wo` is a
# write-only argument: Terraform sends it and forgets it, so it is absent from
# state, from a saved plan and from `terraform show`.
resource "aws_secretsmanager_secret_version" "enrolment" {
  secret_id                = aws_secretsmanager_secret.agent.id
  secret_string_wo         = jsonencode({ code = var.enrolment_code, stackNonce = var.stack_nonce })
  secret_string_wo_version = var.enrolment_version
  version_stages           = [local.enrolment_stage]
}

resource "aws_cloudwatch_log_group" "agent" {
  name              = "/ecs/${var.name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

resource "aws_ecs_task_definition" "agent" {
  family                   = var.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  tags                     = var.tags

  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }

  # NO `secrets` BLOCK. ECS can inject a Secrets Manager value straight into an
  # environment variable, and it is the wrong tool here: the injection happens
  # once at task start, so the container could read the token but could never
  # write the one it exchanges. The bootstrap talks to Secrets Manager itself,
  # with the two-action statement iam.tf grants, and that is what makes the
  # enrolment stick.
  container_definitions = jsonencode([
    {
      name        = "agent"
      image       = var.image
      essential   = true
      environment = [for key, value in local.environment : { name = key, value = value }]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.agent.name
          "awslogs-region"        = data.aws_region.current.region
          "awslogs-stream-prefix" = "agent"
        }
      }
    },
  ])
}

data "aws_region" "current" {}

resource "aws_cloudwatch_event_rule" "schedule" {
  name                = "${var.name}-schedule"
  description         = "Runs the cloud map Fargate agent every ${var.schedule_minutes} minutes."
  schedule_expression = local.schedule_expression
  tags                = var.tags
}

resource "aws_cloudwatch_event_target" "schedule" {
  rule      = aws_cloudwatch_event_rule.schedule.name
  target_id = "${var.name}-task"
  arn       = local.cluster_arn
  role_arn  = aws_iam_role.events.arn

  ecs_target {
    task_definition_arn = aws_ecs_task_definition.agent.arn
    task_count          = 1
    launch_type         = "FARGATE"
    platform_version    = "LATEST"

    network_configuration {
      subnets          = var.subnet_ids
      security_groups  = var.security_group_ids
      assign_public_ip = var.assign_public_ip
    }
  }
}
