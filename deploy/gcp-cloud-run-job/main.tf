# SPDX-License-Identifier: MIT
#
# The customer-side scheduled agent: one Cloud Run job, one Cloud Scheduler
# trigger, one service account, and two Secret Manager secrets — one Terraform
# writes and the agent reads, one the agent writes and Terraform never reads.
#
# There is no ingest_token variable here, and there never will be. See README.md.

terraform {
  # Write-only arguments (`*_wo`) arrived in Terraform 1.11; ephemeral input
  # variables in 1.10. The enrolment envelope needs both.
  required_version = ">= 1.11"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.14"
    }
  }
}

locals {
  agent_name = "cloudmap-agent"
  labels     = { "managed-by" = "cloudmap" }
}

resource "google_service_account" "agent" {
  project      = var.project_id
  account_id   = local.agent_name
  display_name = "cloudmap inventory agent"
  description  = "Reads Cloud Asset Inventory metadata and pushes a topology snapshot. Never reads a data plane."
}

# The envelope Terraform writes. It holds a single-use code and the nonce beside
# it — never a credential — and it is the only secret Terraform ever writes to.
resource "google_secret_manager_secret" "enrolment" {
  project   = var.project_id
  secret_id = "${local.agent_name}-enrolment"
  labels    = local.labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "enrolment" {
  secret = google_secret_manager_secret.enrolment.id

  # `secret_data_wo` is a write-only argument: the value is sent to the API and
  # is never written to state or to a saved plan. The version counter beside it
  # is what tells Terraform the value changed, because it has nothing to diff.
  secret_data_wo         = jsonencode({ code = var.enrolment_code, stackNonce = var.stack_nonce })
  secret_data_wo_version = var.enrolment_version
}

# The token secret is created empty and Terraform adds no version to it. The
# agent spends the enrolment code once and writes what it gets back here.
#
# Two secrets rather than two versions of one, because Secret Manager has no
# staging labels: if Terraform owned a version of the same secret, its next
# refresh would find the agent's version in front of its own and plan to write
# a spent envelope back over a working token on the next apply. One writer per
# secret, no collision.
resource "google_secret_manager_secret" "token" {
  project   = var.project_id
  secret_id = "${local.agent_name}-token"
  labels    = local.labels

  replication {
    auto {}
  }
}

resource "google_cloud_run_v2_job" "agent" {
  project             = var.project_id
  name                = local.agent_name
  location            = var.region
  labels              = local.labels
  deletion_protection = false

  template {
    task_count = 1

    template {
      service_account = google_service_account.agent.email
      timeout         = "${var.timeout_seconds}s"
      max_retries     = 1

      containers {
        # Pinned by digest: see the `agent_image` validation in variables.tf.
        image = var.agent_image

        resources {
          limits = {
            cpu    = var.task_cpu
            memory = var.task_memory
          }
        }

        # Configuration only. The two secrets are read by the agent through the
        # Secret Manager API at run time, by name — never mounted as an
        # environment variable, so a crash dump or a `describe` of the job
        # cannot show a credential.
        env {
          name  = "CLOUDMAP_SCOPE"
          value = var.discovery_scope
        }

        env {
          name  = "CLOUDMAP_INGEST_URL"
          value = var.ingest_url
        }

        env {
          name  = "CLOUDMAP_ENROLMENT_SECRET"
          value = google_secret_manager_secret.enrolment.id
        }

        env {
          name  = "CLOUDMAP_TOKEN_SECRET"
          value = google_secret_manager_secret.token.id
        }
      }
    }
  }

  # Changing this token starts one execution. It is how the first discovery runs
  # during `terraform apply` without a local `gcloud` and without a provisioner.
  start_execution_token = var.invoke_on_apply ? "enrolment-${var.enrolment_version}" : null

  lifecycle {
    ignore_changes = [start_execution_token]
  }
}

resource "google_cloud_scheduler_job" "agent" {
  project     = var.project_id
  name        = "${local.agent_name}-schedule"
  region      = var.region
  description = "Recurring cloudmap discovery"
  schedule    = var.schedule_cron
  time_zone   = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "https://${var.region}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${var.project_id}/jobs/${google_cloud_run_v2_job.agent.name}:run"

    oauth_token {
      service_account_email = google_service_account.scheduler.email
    }
  }
}

# A second identity, whose only grant is "may start that one job". The agent's
# own account never gets run.jobs.run, so a compromised discovery run cannot
# re-trigger itself in a loop.
resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "${local.agent_name}-trigger"
  display_name = "cloudmap agent trigger"
}
