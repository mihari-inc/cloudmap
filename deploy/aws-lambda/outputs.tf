# SPDX-License-Identifier: MIT
#
# Outputs are state, and state is a file customers copy around. Nothing here is
# a credential: there is no token output, no enrolment output and no secret
# value output, because `sensitive = true` on an output hides it from the
# console and from nothing else.

output "function_arn" {
  description = "ARN of the agent Lambda."
  value       = aws_lambda_function.agent.arn
}

output "function_name" {
  description = "Name of the agent Lambda, for `aws lambda invoke` when you want a pass right now."
  value       = aws_lambda_function.agent.function_name
}

output "role_arn" {
  description = "ARN of the read-only role the agent runs as."
  value       = aws_iam_role.agent.arn
}

output "secret_arn" {
  description = <<-EOT
    ARN of the secret the agent keeps its credentials in. The ARN is an address,
    not a credential; reading the value it points at needs secretsmanager
    permissions this module grants to nothing but the agent's own role.
  EOT
  value       = aws_secretsmanager_secret.agent.arn
}

output "schedule_rule_arn" {
  description = "ARN of the EventBridge rule that runs the agent."
  value       = aws_cloudwatch_event_rule.schedule.arn
}

output "log_group_name" {
  description = "CloudWatch log group carrying the agent's own output, including its fingerprint."
  value       = aws_cloudwatch_log_group.agent.name
}

output "agent_package_integrity" {
  description = "Integrity of the tarball that was actually bundled. Copy it into agent_package_integrity to pin it."
  value       = data.external.bundle.result.integrity
}

output "first_run_status" {
  description = "Status of the discovery pass fired during apply: ok, partial or failed. Null when invoke_on_apply is false."
  value       = var.invoke_on_apply ? try(jsondecode(aws_lambda_invocation.first_run[0].result).status, "unknown") : null
}
