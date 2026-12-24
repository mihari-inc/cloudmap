// SPDX-License-Identifier: MIT

/**
 * The Azure grant this provider needs.
 *
 * The text is not written here. The engine owns `azure.json` so that
 * `cloudmap policy azure` prints the role with no provider package installed,
 * and a provider re-exports the entry rather than restating it — one source,
 * exactly as the AWS and Kubernetes providers do. What this module adds is the
 * check that the grant and the *queries this package actually runs* still
 * agree: {@link uncoveredActions} is empty exactly when every ARG table read by
 * `kql.ts` is covered by a read action of the shipped role.
 */
import { azureRoleDocument, policyFor } from '@mihari/cloudmap/policy';
import type { AzureRoleDocument, PolicyEntry } from '@mihari/cloudmap/policy';

export { AZURE_READER_ROLE_ID, AZURE_READER_ROLE_NAME, azureRoleDocument } from '@mihari/cloudmap/policy';

/**
 * Control-plane actions this package's queries need.
 *
 * Azure Resource Graph is itself a read of the ARM control plane: it returns a
 * resource to a caller exactly when that caller could have read the resource
 * directly. So the actions here are the ones ARG applies on the caller's
 * behalf, not a separate ARG permission.
 */
export const REQUIRED_ACTIONS: readonly string[] = Object.freeze([
  'Microsoft.Resources/subscriptions/read',
  'Microsoft.Resources/subscriptions/resourceGroups/read',
  'Microsoft.ResourceGraph/resources/read',
]);

/** Whether one granted action pattern covers one required action. */
const covers = (granted: string, required: string): boolean => {
  if (granted === required) return true;
  if (!granted.includes('*')) return false;
  const pattern = new RegExp(`^${granted.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
  return pattern.test(required);
};

/**
 * The actions this package needs that the shipped role does not grant.
 *
 * @param role - the role to check; the shipped Reader role by default.
 * @returns the uncovered actions; empty when the role covers every query.
 */
export const uncoveredActions = (role: AzureRoleDocument = azureRoleDocument()): readonly string[] =>
  REQUIRED_ACTIONS.filter(
    (required) =>
      !role.permissions.some(
        (permission) =>
          permission.actions.some((granted) => covers(granted, required)) &&
          !permission.notActions.some((denied) => covers(denied, required)),
      ),
  );

/**
 * The policy this provider prints, in the `DiscoveryProvider.policy()` shape.
 *
 * @returns the single shipped Azure entry.
 */
export const policy = (): readonly PolicyEntry[] => [policyFor('azure')];
