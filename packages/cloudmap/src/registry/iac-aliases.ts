// SPDX-License-Identifier: MIT

/** The IaC alias table: Terraform / Pulumi / CloudFormation type names -> canonical provider types. */
import { AWS_TERRAFORM_ALIASES } from './iac-aliases-aws.js';
import { AZURE_TERRAFORM_ALIASES, GCP_TERRAFORM_ALIASES } from './iac-aliases-azure-gcp.js';
import { K8S_TERRAFORM_ALIASES, PULUMI_ALIASES } from './iac-aliases-k8s-pulumi.js';
import type { AliasEntry, IacFormat } from './types.js';

/** Every alias row (terraform + pulumi). CloudFormation types are canonical already. */
export const TYPE_ALIASES: readonly AliasEntry[] = Object.freeze([
  ...AWS_TERRAFORM_ALIASES,
  ...AZURE_TERRAFORM_ALIASES,
  ...GCP_TERRAFORM_ALIASES,
  ...K8S_TERRAFORM_ALIASES,
  ...PULUMI_ALIASES,
]);

const aliasKey = (format: IacFormat, alias: string): string => `${format} ${alias}`;

const ALIAS_INDEX: ReadonlyMap<string, AliasEntry> = new Map(TYPE_ALIASES.map((a) => [aliasKey(a.format, a.alias), a]));

const CFN_PREFIX = 'AWS::';

/**
 * Looks an IaC type name up. CloudFormation `AWS::*` names are their own canonical
 * type. Returns `undefined` for unknown names (callers then use `terraform:<type>`).
 */
export const resolveAlias = (alias: string, format: IacFormat = 'terraform'): AliasEntry | undefined => {
  if (format === 'cloudformation') {
    return alias.startsWith(CFN_PREFIX) ? Object.freeze({ format, alias, provider: 'aws', type: alias }) : undefined;
  }
  return ALIAS_INDEX.get(aliasKey(format, alias));
};
