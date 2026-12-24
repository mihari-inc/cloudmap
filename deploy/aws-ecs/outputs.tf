# SPDX-License-Identifier: MIT
#
# Nothing here is a credential. There is no token output and no secret-value
# output: `sensitive = true` on an output hides it from the console and from
# nothing else, least of all from the state file.

output "cluster_arn" {
  description = "ECS cluster the agent runs in, whether this module created it or was given one."
  value       = local.cluster_arn
}

output "task_definition_arn" {
  description = "ARN of the agent task definition."
  value       = aws_ecs_task_definition.agent.arn
}

output "task_role_arn" {
  description = "ARN of the read-only role the agent's own code runs as."
  value       = aws_iam_role.task.arn
}

output "secret_arn" {
  description = "ARN of the secret the agent keeps its credentials in. An address, not a credential."
  value       = aws_secretsmanager_secret.agent.arn
}

output "schedule_rule_arn" {
  description = "ARN of the EventBridge rule that starts the task."
  value       = aws_cloudwatch_event_rule.schedule.arn
}

output "log_group_name" {
  description = "CloudWatch log group carrying the agent's own output, including its fingerprint."
  value       = aws_cloudwatch_log_group.agent.name
}

# ECS has no equivalent of `aws_lambda_invocation`: there is no resource that
# runs a task once during apply and waits for it. Rather than hide an AWS CLI
# call inside a provisioner - which would make the module depend on a binary it
# never declared and fail the apply when it is missing - the command is printed
# here, so a customer who has just applied does not wait a full schedule period
# to see anything on the map.
output "first_run_command" {
  description = "Run this once after apply to fire the first discovery pass immediately."
  value = join(" ", [
    "aws ecs run-task",
    "--cluster ${local.cluster_arn}",
    "--task-definition ${aws_ecs_task_definition.agent.arn}",
    "--launch-type FARGATE",
    "--network-configuration 'awsvpcConfiguration={subnets=[${join(",", var.subnet_ids)}],securityGroups=[${join(",", var.security_group_ids)}],assignPublicIp=${var.assign_public_ip ? "ENABLED" : "DISABLED"}}'",
  ])
}
