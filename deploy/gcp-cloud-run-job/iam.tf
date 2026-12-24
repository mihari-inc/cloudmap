# SPDX-License-Identifier: MIT
#
# Every grant in this module, and nothing else.
#
# The two inventory roles come from `var.agent_roles`, which is generated from
# the engine's own policy document by ../../scripts/sync-gcp-roles.mjs. The
# document `cloudmap policy gcp` prints and the roles this module binds are
# therefore the same text, and `gcp.test.ts` fails when they drift.
#
# Grants that are not about reading inventory live below the divider, never
# appended to the inventory roles: the printed document must stay the whole
# truth about what the agent may read.

locals {
  scope_parts = split("/", var.discovery_scope)
  scope_kind  = local.scope_parts[0]
  scope_id    = local.scope_parts[1]

  bind_org     = var.grant_roles_at_scope && local.scope_kind == "organizations"
  bind_folder  = var.grant_roles_at_scope && local.scope_kind == "folders"
  bind_project = var.grant_roles_at_scope && local.scope_kind == "projects"

  agent_member = "serviceAccount:${google_service_account.agent.email}"
}

resource "google_organization_iam_member" "agent" {
  for_each = local.bind_org ? toset(var.agent_roles) : toset([])

  org_id = local.scope_id
  role   = each.value
  member = local.agent_member
}

resource "google_folder_iam_member" "agent" {
  for_each = local.bind_folder ? toset(var.agent_roles) : toset([])

  folder = var.discovery_scope
  role   = each.value
  member = local.agent_member
}

resource "google_project_iam_member" "agent_scope" {
  for_each = local.bind_project ? toset(var.agent_roles) : toset([])

  project = local.scope_id
  role    = each.value
  member  = local.agent_member
}

# ---------------------------------------------------------------------------
# Not inventory reads: the two secrets, and the right to start the job.
# ---------------------------------------------------------------------------

# Read the envelope. Reading it does not let the agent keep what it buys.
resource "google_secret_manager_secret_iam_member" "enrolment_read" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.enrolment.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = local.agent_member
}

# Add a version to the token secret, and read the token back on later runs.
# Without the write, the exchanged token would die with the first execution,
# every later run would present the same spent code, and every later run would
# be refused — a deployment that works once and then fails for ever, on a
# schedule. `secretVersionAdder` adds versions and cannot read or destroy them,
# which is why it is paired with the accessor rather than replaced by admin.
resource "google_secret_manager_secret_iam_member" "token_add" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.token.secret_id
  role      = "roles/secretmanager.secretVersionAdder"
  member    = local.agent_member
}

resource "google_secret_manager_secret_iam_member" "token_read" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.token.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = local.agent_member
}

resource "google_cloud_run_v2_job_iam_member" "scheduler_invoke" {
  project  = var.project_id
  location = google_cloud_run_v2_job.agent.location
  name     = google_cloud_run_v2_job.agent.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.scheduler.email}"
}
