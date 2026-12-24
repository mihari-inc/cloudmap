// SPDX-License-Identifier: MIT

/**
 * Type registry barrel: provider-native type -> kind / category / service.
 *
 * The mechanics and the eagerly bundled rows are in `./core.ts`; the tables loaded on
 * demand are in `./lazy.ts`. This module is the Node-side surface — it re-exports every
 * provider table and the IaC alias tables, so importing it is importing all of them.
 * THAT IS WHY THE ICON CHAIN IMPORTS `./core.js` AND NOT THIS FILE: `../icons/provider.ts`
 * is reachable from `./view` and `./render`, whose closure is budgeted, and a barrel
 * import there would put Azure, Google Cloud and the alias tables back on the wire.
 */
import { AWS_SYNTHETIC_TYPES, AWS_TYPES } from './aws-types.js';
import { AZURE_TYPES } from './azure-types.js';
import { GCP_TYPES } from './gcp-types.js';
import { K8S_TYPES } from './k8s-types.js';
import { TERRAFORM_PREFIX, createRegistry } from './core.js';
import type { TypeRegistry } from './core.js';
import { resolveAlias } from './iac-aliases.js';
import type { IacFormat, ResolvedType } from './types.js';

export * from './types.js';
export {
  EAGER_PROVIDERS,
  EAGER_TYPES,
  TERRAFORM_PREFIX,
  categoryOf,
  createRegistry,
  defaultRegistry,
  normaliseType,
  resolveType,
} from './core.js';
export type { TypeRegistry } from './core.js';
export { LAZY_PROVIDERS, isLazyProvider, loadProviderTypes, loadRegistry } from './lazy.js';
export { AWS_TYPES, AWS_TYPES_GENERATOR, AWS_SYNTHETIC_TYPES } from './aws-types.js';
export { AWS_KIND_MAP, AWS_SERVICE_ALIASES, AWS_SERVICE_CATEGORIES } from './aws-kinds.js';
export { GCP_TYPES } from './gcp-types.js';
export { AZURE_TYPES } from './azure-types.js';
export { K8S_TYPES } from './k8s-types.js';
export { TYPE_ALIASES, resolveAlias } from './iac-aliases.js';
export { AZURE_NAMESPACE_CATEGORIES, GCP_API_CATEGORIES } from './service-categories.js';

/**
 * Every shipped row, all providers at once.
 *
 * The IaC importers run in Node, where nothing is budgeted, and an alias table that maps
 * `azurerm_linux_virtual_machine` to an Azure type is worthless without the Azure rows
 * behind it — so this is what {@link resolveIacType} resolves against, and the importer
 * behaves exactly as it did before the split. Browser code must never reach for it:
 * `defaultRegistry` plus `loadRegistry()` is the browser's pair.
 */
export const fullRegistry: TypeRegistry = createRegistry([...AWS_TYPES, ...AWS_SYNTHETIC_TYPES, ...AZURE_TYPES, ...GCP_TYPES, ...K8S_TYPES]);

/** Resolution of an IaC type name: `aliased` tells whether the alias table knew it. */
export interface ResolvedIacType extends ResolvedType {
  readonly aliased: boolean;
}

/**
 * Resolves a Terraform / Pulumi / CloudFormation type name through the alias table
 * and the registry. Unknown names stay under the `terraform` provider as
 * `terraform:<type>` with `kind: 'unknown'`; never throws.
 */
export const resolveIacType = (
  alias: string,
  format: IacFormat = 'terraform',
  registry: TypeRegistry = fullRegistry,
): ResolvedIacType => {
  const hit = resolveAlias(alias, format);
  return hit === undefined
    ? Object.freeze({ ...registry.resolve('terraform', `${TERRAFORM_PREFIX}${alias}`), aliased: false })
    : Object.freeze({ ...registry.resolve(hit.provider, hit.type), aliased: true });
};
