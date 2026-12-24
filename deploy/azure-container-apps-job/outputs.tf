# SPDX-License-Identifier: MIT
#
# Outputs are state, and state is a file customers copy around. Nothing here is
# a credential: there is no token output, no enrolment output and no secret
# value output, because `sensitive = true` on an output hides it from the
# console and from nothing else.

output "job_name" {
  description = "Name of the agent job, for `az containerapp job start` when you want a pass right now."
  value       = azurerm_container_app_job.agent.name
}

output "job_id" {
  description = "ARM id of the agent job."
  value       = azurerm_container_app_job.agent.id
}

output "identity_principal_id" {
  description = "Object id of the identity the agent runs as; the principal the Reader assignment is on."
  value       = azurerm_user_assigned_identity.agent.principal_id
}

output "identity_client_id" {
  description = "Client id of the agent identity, as the Azure credential chain wants it."
  value       = azurerm_user_assigned_identity.agent.client_id
}

output "role_assignment_scope" {
  description = "Scope the Reader role was assigned at. This, not the role, is what the agent can see."
  value       = azurerm_role_assignment.reader.scope
}

output "key_vault_uri" {
  description = <<-EOT
    URI of the vault the agent keeps its credentials in. The URI is an address,
    not a credential; reading the secrets it points at needs the Key Vault role
    this module grants to nothing but the agent's own identity.
  EOT
  value       = local.vault_uri
}

output "log_analytics_workspace_id" {
  description = "Workspace carrying the agent's own output, including its fingerprint."
  value       = azurerm_log_analytics_workspace.agent.id
}

output "schedule_cron" {
  description = "Cron expression the job actually runs on, derived from schedule_minutes."
  value       = local.cron_expression
}
