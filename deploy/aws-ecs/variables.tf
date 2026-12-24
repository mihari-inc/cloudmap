# SPDX-License-Identifier: MIT
#
# Inputs of the scheduled Fargate agent.
#
# Same rule as the Lambda module, for the same reason: there is no ingest-token
# variable here. Terraform writes every input into tfstate and into every saved
# plan in plaintext. See ../aws-lambda/README.md for the argument in full.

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

variable "image" {
  description = <<-EOT
    Container image running the agent, built from the Dockerfile beside this
    module and pushed to a registry the task can pull from. It is a required
    input rather than a default pointing at a registry we control, because a
    Fargate task pulling from a vendor's registry is a supply-chain decision the
    customer should make deliberately.
  EOT
  type        = string
}

variable "enrolment_code" {
  description = <<-EOT
    Single-use enrolment code from the Install page. It is NOT the ingest token:
    it buys one, once, and is worthless after that exchange and after 60 minutes.
    Declared `ephemeral` (Terraform >= 1.10), so its value is never written to
    state or to a saved plan.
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
  description = "Nonce minted with the enrolment code, and required alongside it."
  type        = string
  sensitive   = true
  ephemeral   = true

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.stack_nonce))
    error_message = "stack_nonce must be the 32-character hex nonce the Install page generated."
  }
}

variable "enrolment_version" {
  description = "Bump this when you re-enrol with a fresh code; a write-only argument leaves nothing in state for Terraform to compare."
  type        = number
  default     = 1
}

variable "schedule_minutes" {
  description = <<-EOT
    Minutes between discovery passes. The default is an hour rather than the
    Lambda module's quarter of an hour: this variant exists for estates above
    10k resources, where a pass is minutes of API calls and a quarter-hour
    cadence buys nothing but throttling.
  EOT
  type        = number
  default     = 60

  validation {
    condition     = var.schedule_minutes >= 5 && var.schedule_minutes <= 1440
    error_message = "schedule_minutes must be between 5 and 1440."
  }
}

variable "subnet_ids" {
  description = "Subnets the task runs in. They need a route to the ingest URL and to the AWS APIs, through NAT or through VPC endpoints."
  type        = list(string)

  validation {
    condition     = length(var.subnet_ids) > 0
    error_message = "subnet_ids must name at least one subnet."
  }
}

variable "security_group_ids" {
  description = "Security groups for the task. Empty uses the VPC default group, which is rarely what you want."
  type        = list(string)
  default     = []
}

variable "assign_public_ip" {
  description = "Give the task a public IP. Only needed in a public subnet with no NAT gateway."
  type        = bool
  default     = false
}

variable "cluster_arn" {
  description = "Existing ECS cluster to run in. Empty creates one named after `name`."
  type        = string
  default     = ""
}

variable "cpu" {
  description = "Fargate CPU units. 2048 is 2 vCPU, which is what a 10k-resource estate wants."
  type        = number
  default     = 2048
}

variable "memory" {
  description = "Fargate memory in MB. The whole estate is held in memory while the graph is built."
  type        = number
  default     = 8192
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
  description = "Role the provider adapter assumes for discovery. Empty means the task role itself."
  type        = string
  default     = ""
}

variable "accept_excess_permissions" {
  description = "Run even when the self-check finds permissions the agent does not need. Leave false."
  type        = bool
  default     = false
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
  description = "Recovery window of the secret on destroy. 0 deletes it immediately."
  type        = number
  default     = 7
}

variable "agent_package_version" {
  description = "Version of @mihari/cloudmap-cli whose inventory policy is attached to the task role. Match the image."
  type        = string
  default     = "0.1.0"
}

variable "build_dir" {
  description = "Where the printed policy is cached. Empty caches under the module directory."
  type        = string
  default     = ""
}

variable "tags" {
  description = "Tags applied to every resource this module creates."
  type        = map(string)
  default     = {}
}
