# SPDX-License-Identifier: MIT
#
# The scheduled cloud map agent, as an Azure Container Apps job.
#
# Terraform 1.11 is the floor, and not for taste: `ephemeral` input variables
# (1.10) may only legally land in a *write-only* argument, and write-only
# arguments arrived in 1.11. That pair is the whole mechanism by which the
# enrolment code reaches the job without ever touching state or a saved plan.

terraform {
  required_version = ">= 1.11.0"

  required_providers {
    azurerm = {
      source = "hashicorp/azurerm"
      # Write-only arguments on `azurerm_key_vault_secret` (`value_wo`) are what
      # keep the enrolment pair out of state. If a plan reports `value_wo` as an
      # unsupported argument, raise this pin rather than falling back to `value`.
      version = ">= 4.20.0, < 5.0.0"
    }
  }
}

data "azurerm_client_config" "current" {}

locals {
  # Container Apps jobs take a cron expression, not an interval.
  cron_expression = var.schedule_minutes % 60 == 0 ? format("0 */%d * * *", var.schedule_minutes / 60) : format("*/%d * * * *", var.schedule_minutes)
  scope_label     = var.scope_name != "" ? var.scope_name : var.scope_id
  vault_id        = var.key_vault_id != "" ? var.key_vault_id : azurerm_key_vault.agent[0].id
  vault_uri       = var.key_vault_id != "" ? data.azurerm_key_vault.existing[0].vault_uri : azurerm_key_vault.agent[0].vault_uri
}

# -- Identity -----------------------------------------------------------------
#
# A user-assigned identity, so the grant survives the job being replaced and so
# the role assignment is readable on its own in the portal.

resource "azurerm_user_assigned_identity" "agent" {
  name                = "${var.name}-id"
  location            = var.location
  resource_group_name = var.resource_group_name
  tags                = var.tags
}

# The one grant. Reader at the chosen scope: no dataActions, so no blob, row or
# secret value is reachable with it. The scope is what limits the blast radius.
resource "azurerm_role_assignment" "reader" {
  scope                = var.scope_id
  role_definition_name = var.role_definition_name
  principal_id         = azurerm_user_assigned_identity.agent.principal_id
  principal_type       = "ServicePrincipal"
}

# -- Credential storage -------------------------------------------------------

data "azurerm_key_vault" "existing" {
  count               = var.key_vault_id != "" ? 1 : 0
  name                = element(split("/", var.key_vault_id), length(split("/", var.key_vault_id)) - 1)
  resource_group_name = element(split("/", var.key_vault_id), 4)
}

resource "azurerm_key_vault" "agent" {
  count                      = var.key_vault_id != "" ? 0 : 1
  name                       = substr(replace("${var.name}kv${substr(sha256(var.scope_id), 0, 8)}", "-", ""), 0, 24)
  location                   = var.location
  resource_group_name        = var.resource_group_name
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  purge_protection_enabled   = false
  soft_delete_retention_days = 7
  # RBAC rather than access policies: the agent's permission is then one role
  # assignment, visible next to the Reader one, instead of a second model.
  enable_rbac_authorization = true
  tags                      = var.tags
}

# The apply must be able to write the enrolment pair; the agent must be able to
# read it and to write the token back. Nothing else gets a permission here.
resource "azurerm_role_assignment" "vault_agent" {
  scope                = local.vault_id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = azurerm_user_assigned_identity.agent.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "vault_apply" {
  count                = var.key_vault_id != "" ? 0 : 1
  scope                = local.vault_id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

# THE POINT OF THE MODULE.
#
# `value_wo` is a write-only argument: Terraform sends it to Azure and then
# forgets it. It is never written to state, never written to a saved plan, and
# never returned by a refresh. It is the only legal destination for the
# `ephemeral` variables above, which is why this is not simply `value = ...`.
#
# `value_wo_version` is how a *new* code gets written: with no value in state,
# Terraform cannot tell that the code changed, so the counter tells it.
resource "azurerm_key_vault_secret" "enrolment" {
  name             = "cloudmap-enrolment"
  key_vault_id     = local.vault_id
  value_wo         = jsonencode({ code = var.enrolment_code, stackNonce = var.stack_nonce })
  value_wo_version = var.enrolment_version
  content_type     = "application/json"
  tags             = var.tags

  depends_on = [azurerm_role_assignment.vault_apply]
}

# -- Observability ------------------------------------------------------------

resource "azurerm_log_analytics_workspace" "agent" {
  name                = "${var.name}-logs"
  location            = var.location
  resource_group_name = var.resource_group_name
  sku                 = "PerGB2018"
  retention_in_days   = var.log_retention_days
  tags                = var.tags
}

# -- The job ------------------------------------------------------------------

resource "azurerm_container_app_environment" "agent" {
  name                       = "${var.name}-env"
  location                   = var.location
  resource_group_name        = var.resource_group_name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.agent.id
  tags                       = var.tags
}

resource "azurerm_container_app_job" "agent" {
  name                         = "${var.name}-job"
  location                     = var.location
  resource_group_name          = var.resource_group_name
  container_app_environment_id = azurerm_container_app_environment.agent.id
  replica_timeout_in_seconds   = var.timeout_seconds
  replica_retry_limit          = 1
  tags                         = var.tags

  schedule_trigger_config {
    cron_expression          = local.cron_expression
    parallelism              = 1
    replica_completion_count = 1
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.agent.id]
  }

  template {
    container {
      name   = "agent"
      image  = var.agent_image
      cpu    = var.cpu
      memory = var.memory

      # Addresses only. The vault URI and the secret names are not credentials:
      # reading what they point at needs the role assignment above, which this
      # module grants to nothing but the agent's own identity.
      env {
        name  = "CLOUDMAP_INGEST_URL"
        value = var.ingest_url
      }
      env {
        name  = "CLOUDMAP_AZURE_SCOPE_ID"
        value = var.scope_id
      }
      env {
        name  = "CLOUDMAP_AZURE_SUBSCRIPTIONS"
        value = var.subscription_ids
      }
      env {
        name  = "CLOUDMAP_SCOPE_NAME"
        value = local.scope_label
      }
      env {
        name  = "CLOUDMAP_KEY_VAULT_URI"
        value = local.vault_uri
      }
      env {
        name  = "CLOUDMAP_ENROLMENT_SECRET"
        value = azurerm_key_vault_secret.enrolment.name
      }
      env {
        name  = "CLOUDMAP_TOKEN_SECRET"
        value = "cloudmap-token"
      }
      env {
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.agent.client_id
      }
    }
  }

  depends_on = [
    azurerm_role_assignment.reader,
    azurerm_role_assignment.vault_agent,
  ]
}

# -- First pass ---------------------------------------------------------------
#
# Stack creation takes minutes and the schedule is 15, so without this a
# customer stares at an empty map after a successful apply. `az` is used rather
# than a provider resource because starting a job is an action, not a state.

resource "terraform_data" "first_run" {
  count = var.invoke_on_apply ? 1 : 0

  triggers_replace = [azurerm_container_app_job.agent.id, var.enrolment_version]

  provisioner "local-exec" {
    command = "az containerapp job start --name ${azurerm_container_app_job.agent.name} --resource-group ${var.resource_group_name}"
  }
}
