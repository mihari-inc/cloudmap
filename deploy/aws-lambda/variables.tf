# SPDX-License-Identifier: MIT
#
# Inputs of the scheduled Lambda agent.
#
# READ THE ONE RULE FIRST: there is no `ingest_token` variable here, and there
# never will be. Terraform writes every input value into the state file and into
# every saved plan, in plaintext, `sensitive = true` or not - and those are the
# files this product invites customers to upload to it. See README.md.

variable "name" {
  description = "Name prefix for every resource this module creates."
  type        = string
  default     = "cloudmap-agent"

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{2,48}$", var.name))
    error_message = "name must be 3-49 lowercase letters, digits or hyphens, starting with a letter or digit."
  }
}

variable "ingest_url" {
  description = "Base URL of the Mihari cloud map ingest API, ending in /v1/ingest/cloudmap."
  type        = string

  validation {
    condition     = can(regex("^https://[^/]+/v1/ingest/cloudmap$", var.ingest_url))
    error_message = "ingest_url must be an https URL ending in /v1/ingest/cloudmap, exactly as the Install page prints it."
  }
}

variable "enrolment_code" {
  description = <<-EOT
    Single-use enrolment code from the Install page. It is NOT the ingest token:
    it buys one, once, and is worthless after that exchange and after 60 minutes.
    Declared `ephemeral` (Terraform >= 1.10), so its value is never written to
    state or to a saved plan, and it may only be used by the write-only argument
    on the Secrets Manager version below.
  EOT
  type        = string
  sensitive   = true
  ephemeral   = true

  validation {
    condition     = can(regex("^[A-Za-z0-9_-]{43}$", var.enrolment_code))
    error_message = "enrolment_code must be the 43-character base64url code the Install page generated."
  }
}

variable "stack_nonce" {
  description = <<-EOT
    Nonce minted with the enrolment code, and required alongside it. It exists so
    that a code read off somebody's screen cannot be redeemed from a stack the
    reader controls: the exchange demands the pair.
  EOT
  type        = string
  sensitive   = true
  ephemeral   = true

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.stack_nonce))
    error_message = "stack_nonce must be the 32-character hex nonce the Install page generated."
  }
}

variable "enrolment_version" {
  description = <<-EOT
    Bump this when you re-enrol with a fresh code. A write-only argument carries
    no value in state, so Terraform cannot see that the code changed; this
    counter is how you tell it to write the new one.
  EOT
  type        = number
  default     = 1
}

variable "schedule_minutes" {
  description = "Minutes between discovery passes. The first pass runs at apply time, not at the first tick."
  type        = number
  default     = 15

  validation {
    condition     = var.schedule_minutes >= 5 && var.schedule_minutes <= 1440
    error_message = "schedule_minutes must be between 5 and 1440; below 5 the agent spends more on API calls than the map is worth."
  }
}

variable "scope" {
  description = "Discovery scope: \"account\" for the whole account, \"self\" for the caller's own resources."
  type        = string
  default     = "account"

  validation {
    condition     = contains(["account", "self"], var.scope)
    error_message = "scope must be \"account\" or \"self\"."
  }
}

variable "scope_name" {
  description = "Display name of this scope in the map. Defaults to the account id when empty."
  type        = string
  default     = ""
}

variable "regions" {
  description = "Comma-separated region list. Empty means every region the account has enabled."
  type        = string
  default     = ""
}

variable "role_arn" {
  description = "Role the provider adapter assumes for discovery. Empty means the Lambda's own role."
  type        = string
  default     = ""
}

variable "accept_excess_permissions" {
  description = "Run even when the self-check finds permissions the agent does not need. Leave false."
  type        = bool
  default     = false
}

variable "memory_size" {
  description = "Lambda memory in MB. Discovery is IO-bound but holds the whole estate in memory."
  type        = number
  default     = 1024
}

variable "timeout_seconds" {
  description = "Lambda timeout. Above roughly 10k resources, use the Fargate variant in deploy/aws-ecs instead."
  type        = number
  default     = 900

  validation {
    condition     = var.timeout_seconds > 0 && var.timeout_seconds <= 900
    error_message = "timeout_seconds must be between 1 and 900; 900 is the Lambda maximum."
  }
}

variable "log_retention_days" {
  description = "Retention of the agent's CloudWatch log group."
  type        = number
  default     = 30
}

variable "kms_key_id" {
  description = "KMS key for the Secrets Manager secret. Empty uses the AWS-managed key for Secrets Manager."
  type        = string
  default     = ""
}

variable "secret_recovery_days" {
  description = "Recovery window of the secret on destroy. 0 deletes it immediately, which suits a throwaway stack."
  type        = number
  default     = 7
}

variable "invoke_on_apply" {
  description = <<-EOT
    Run the first discovery pass during `terraform apply`. Stack creation takes
    minutes and the schedule is 15, so without this a customer stares at an empty
    map for a quarter of an hour after a successful apply.
  EOT
  type        = bool
  default     = true
}

variable "agent_package_version" {
  description = "Version of @mihari/cloudmap-cli bundled into the Lambda."
  type        = string
  default     = "0.1.0"
}

variable "agent_package_integrity" {
  description = <<-EOT
    Expected `sha512-<base64>` integrity of that tarball. Empty builds anyway and
    prints the observed value so you can pin it; pinning is what stops a later
    apply from silently shipping different bytes.
  EOT
  type        = string
  default     = ""
}

variable "agent_package_tarball" {
  description = "Path of a local tarball to bundle instead of fetching one. The air-gapped path."
  type        = string
  default     = ""
}

variable "aws_package_version" {
  description = "Version of the optional @mihari/cloudmap-aws discovery provider."
  type        = string
  default     = "0.1.0"
}

variable "sdk_package_version" {
  description = "Version of @aws-sdk/client-secrets-manager the bootstrap uses to read and write the secret."
  type        = string
  default     = "3.744.0"
}

variable "build_dir" {
  description = "Where the bundle is staged. Empty stages it under the module directory."
  type        = string
  default     = ""
}

variable "tags" {
  description = "Tags applied to every resource this module creates."
  type        = map(string)
  default     = {}
}
