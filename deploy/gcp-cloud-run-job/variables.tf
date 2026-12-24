# SPDX-License-Identifier: MIT

variable "project_id" {
  type        = string
  description = "Project the agent's own resources live in. Not the discovery scope."
}

variable "region" {
  type        = string
  description = "Region of the Cloud Run job and the scheduler."
  default     = "europe-west1"
}

variable "discovery_scope" {
  type        = string
  description = "CAI scope the agent reads: organizations/<id>, folders/<id> or projects/<id>."

  validation {
    condition     = can(regex("^(organizations|folders|projects)/[a-z0-9][a-z0-9-]*$", var.discovery_scope))
    error_message = "discovery_scope must be organizations/<id>, folders/<id> or projects/<id>."
  }
}

variable "ingest_url" {
  type        = string
  description = "Where the snapshot is pushed. Must end in /v1/ingest/cloudmap."

  validation {
    condition     = endswith(var.ingest_url, "/v1/ingest/cloudmap")
    error_message = "ingest_url must end in /v1/ingest/cloudmap."
  }
}

# Single-use, dead after sixty minutes, and useless without the stack nonce.
# `ephemeral` (Terraform 1.10+) forbids Terraform from persisting the value:
# it cannot reach state and it cannot reach a saved plan.
variable "enrolment_code" {
  type        = string
  description = "Single-use enrolment code from the Install page. Never a token."
  sensitive   = true
  ephemeral   = true
}

variable "stack_nonce" {
  type        = string
  description = "Stack nonce minted beside the enrolment code."
  sensitive   = true
  ephemeral   = true
}

# A write-only argument leaves nothing in state for Terraform to compare
# against, so it cannot tell that the code changed. You tell it, by bumping this.
variable "enrolment_version" {
  type        = number
  description = "Bump by one to re-enrol with a fresh code."
  default     = 1
}

variable "agent_image" {
  type        = string
  description = <<-EOT
    Fully qualified agent image, pinned by digest
    (europe-docker.pkg.dev/<project>/<repo>/cloudmap-agent@sha256:<64 hex>).

    There is no default and there is deliberately no published digest in this
    module yet: nothing is signed and published to a public registry at the time
    of writing, and a module that defaulted to a floating tag would deploy
    whatever that tag pointed at on the day of the apply. See README.md.
  EOT

  validation {
    condition     = can(regex("@sha256:[0-9a-f]{64}$", var.agent_image))
    error_message = "agent_image must be pinned by digest (…@sha256:<64 hex>); a floating tag is not deployable."
  }
}

variable "schedule_cron" {
  type        = string
  description = "Cloud Scheduler cron for the recurring discovery."
  default     = "*/15 * * * *"
}

variable "timeout_seconds" {
  type        = number
  description = "Per-execution timeout. Cloud Run jobs allow up to 24 h; a discovery that needs more than one hour needs a smaller scope."
  default     = 3600

  validation {
    condition     = var.timeout_seconds >= 60 && var.timeout_seconds <= 86400
    error_message = "timeout_seconds must be between 60 and 86400."
  }
}

variable "task_cpu" {
  type        = string
  description = "CPU of the single task."
  default     = "1"
}

variable "task_memory" {
  type        = string
  description = "Memory of the single task."
  default     = "1Gi"
}

variable "invoke_on_apply" {
  type        = bool
  description = "Run the first discovery during `terraform apply` instead of waiting for the schedule."
  default     = true
}

variable "grant_roles_at_scope" {
  type        = bool
  description = <<-EOT
    Bind the two read roles at `discovery_scope` from this module. Set it false
    when the organization's IAM is managed elsewhere; the roles are then granted
    by whoever owns that policy, from the document `cloudmap policy gcp` prints.
  EOT
  default     = true
}

# Written by ../../scripts/sync-gcp-roles.mjs from the engine's own
# packages/cloudmap/src/policy/gcp.yaml, through roles.auto.tfvars.json.
# Never edit it here: `gcp.test.ts` fails when the two disagree.
variable "agent_roles" {
  type        = list(string)
  description = "The roles `cloudmap policy gcp` prints. Generated; do not edit."
}
