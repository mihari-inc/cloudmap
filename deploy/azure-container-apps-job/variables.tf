# SPDX-License-Identifier: MIT
#
# Inputs of the scheduled Container Apps job.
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
    condition     = can(regex("^[a-z0-9][a-z0-9-]{2,20}$", var.name))
    error_message = "name must be 3-21 lowercase letters, digits or hyphens; Container Apps job names are short."
  }
}

variable "location" {
  description = "Azure region the job and its supporting resources live in."
  type        = string
}

variable "resource_group_name" {
  description = "Resource group the module creates its resources in. It must already exist."
  type        = string
}

variable "ingest_url" {
  description = "Base URL of the Mihari cloud map ingest API, ending in /v1/ingest/cloudmap."
  type        = string

  validation {
    condition     = can(regex("^https://[^/]+/v1/ingest/cloudmap$", var.ingest_url))
    error_message = "ingest_url must be an https URL ending in /v1/ingest/cloudmap, exactly as the Install page prints it."
  }
}

variable "scope_id" {
  description = <<-EOT
    ARM id of the scope to discover, and the scope the Reader role is assigned
    at. A management group maps every subscription under it, a subscription maps
    one, a resource group maps only that. This - not the role - is what limits
    the blast radius.
  EOT
  type        = string

  validation {
    condition     = can(regex("^/subscriptions/[0-9a-fA-F-]{36}(/resourceGroups/[^/]+)?$", var.scope_id)) || can(regex("^/providers/Microsoft.Management/managementGroups/[^/]+$", var.scope_id))
    error_message = "scope_id must be a management group, a subscription or a resource group ARM id."
  }
}

variable "subscription_ids" {
  description = <<-EOT
    Subscriptions the agent queries, comma-separated. Empty means "every
    subscription under scope_id", which the agent resolves at run time. Azure
    Resource Graph requires an explicit list on every query, and the agent
    batches it at 300 per query.
  EOT
  type        = string
  default     = ""
}

variable "agent_image" {
  description = <<-EOT
    Container image of the agent, ideally by digest. There is deliberately NO
    default: this module will not fetch an image from a registry it chose for
    you, and this repository ships no pinned digest for one. Supply an image
    from a registry you control; `terraform plan` shows exactly which one runs.
  EOT
  type        = string

  validation {
    condition     = length(trimspace(var.agent_image)) > 0
    error_message = "agent_image must be set; pin it by digest so a later apply cannot silently run different bytes."
  }
}

variable "enrolment_code" {
  description = <<-EOT
    Single-use enrolment code from the Install page. It is NOT the ingest token:
    it buys one, once, and is worthless after that exchange and after 60 minutes.
    Declared `ephemeral` (Terraform >= 1.10), so its value is never written to
    state or to a saved plan, and it may only be used by the write-only argument
    on the Key Vault secret below.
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

variable "role_definition_name" {
  description = <<-EOT
    Built-in role assigned to the agent identity. Leave it at Reader: it is what
    `cloudmap policy azure` prints, it grants no dataActions, and a wider role
    would let the agent read things this product has no business reading.
  EOT
  type        = string
  default     = "Reader"
}

variable "scope_name" {
  description = "Display name of this scope in the map. Defaults to the scope id when empty."
  type        = string
  default     = ""
}

variable "cpu" {
  description = "vCPU for one job execution. Discovery is IO-bound but holds the whole estate in memory."
  type        = number
  default     = 1.0
}

variable "memory" {
  description = "Memory for one job execution, as Container Apps spells it."
  type        = string
  default     = "2Gi"
}

variable "timeout_seconds" {
  description = "Per-execution timeout. A tenant of many subscriptions pages for a while; raise this before raising parallelism."
  type        = number
  default     = 1800

  validation {
    condition     = var.timeout_seconds >= 60 && var.timeout_seconds <= 86400
    error_message = "timeout_seconds must be between 60 and 86400."
  }
}

variable "log_retention_days" {
  description = "Retention of the Log Analytics workspace carrying the agent's own output."
  type        = number
  default     = 30
}

variable "key_vault_id" {
  description = <<-EOT
    Existing Key Vault to keep the agent's credentials in. Empty creates one
    dedicated to the agent, which is the recommended shape: the agent is then
    the only identity with a secret permission on it.
  EOT
  type        = string
  default     = ""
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

variable "tags" {
  description = "Tags applied to every resource this module creates."
  type        = map(string)
  default     = {}
}
