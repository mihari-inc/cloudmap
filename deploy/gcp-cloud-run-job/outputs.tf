# SPDX-License-Identifier: MIT
#
# Nothing here is a credential. No output carries the enrolment code, the stack
# nonce or the ingest token: `sensitive = true` hides a value from the console
# and from nothing else, least of all from state.

output "agent_service_account" {
  description = "Identity to grant the inventory roles to when grant_roles_at_scope is false."
  value       = google_service_account.agent.email
}

output "agent_roles" {
  description = "The roles this stack binds — the same list `cloudmap policy gcp` prints."
  value       = var.agent_roles
}

output "job_name" {
  description = "Cloud Run job running the discovery."
  value       = google_cloud_run_v2_job.agent.name
}

output "token_secret_id" {
  description = "Secret the agent writes its token into. Terraform never reads a version of it."
  value       = google_secret_manager_secret.token.id
}

output "discovery_scope" {
  description = "CAI scope this stack reads."
  value       = var.discovery_scope
}
