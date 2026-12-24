// SPDX-License-Identifier: MIT

/**
 * The Azure grant cloudmap asks for: the **built-in Reader role**.
 *
 * There is deliberately no custom role definition here. Reader is the narrowest
 * built-in grant that lets Azure Resource Graph enumerate the control plane, it
 * is maintained and audited by Microsoft, and every Azure operator already
 * knows exactly what it means — a custom role would be a second document for a
 * customer to review, for no reduction in privilege that matters.
 *
 * Reader's whole permission is a single wildcard read action on the **control
 * plane** (`*` then `/read`), with an empty
 * `dataActions`, and that emptiness is the load-bearing part: no blob, no queue
 * message, no table row, no Key Vault secret *value* is readable with it. The
 * guard rail in `validate.ts` asserts that, so a future edit cannot quietly add
 * a data action.
 *
 * What limits the blast radius is the **scope** of the assignment, not the
 * role: assign it at a management group to map a tenant, at a subscription to
 * map one, at a resource group to map only that. `deploy/azure-container-apps-job`
 * takes that scope as an input and states it in the plan.
 */
import role from './azure.json' with { type: 'json' };

/** One permission block of a role definition. */
export interface AzureRolePermission {
  /** Control-plane actions granted. */
  readonly actions: readonly string[];
  /** Control-plane actions subtracted from {@link AzureRolePermission.actions}. */
  readonly notActions: readonly string[];
  /** Data-plane actions granted; always empty in the shipped role. */
  readonly dataActions: readonly string[];
  /** Data-plane actions subtracted; always empty in the shipped role. */
  readonly notDataActions: readonly string[];
}

/** An Azure RBAC role definition, in the shape ARM returns. */
export interface AzureRoleDocument {
  readonly roleName: string;
  /** GUID of the definition. */
  readonly roleDefinitionId: string;
  /** Tenant-level ARM id of the definition, the form an assignment references. */
  readonly roleDefinitionResourceId: string;
  readonly type: string;
  readonly roleType: string;
  readonly description: string;
  readonly assignableScopes: readonly string[];
  readonly permissions: readonly AzureRolePermission[];
}

interface AzureRoleFile extends AzureRoleDocument {
  readonly $comment: string;
}

const file: AzureRoleFile = role;

/** Name of the built-in role cloudmap asks for. */
export const AZURE_READER_ROLE_NAME = file.roleName;

/** Well-known GUID of the built-in Reader role; the same in every tenant. */
export const AZURE_READER_ROLE_ID = file.roleDefinitionId;

/**
 * The shipped Azure role definition.
 *
 * @returns the Reader role, without the file's `$comment`, frozen.
 */
export const azureRoleDocument = (): AzureRoleDocument => {
  const { $comment: _comment, ...document } = file;
  return Object.freeze({ ...document });
};
