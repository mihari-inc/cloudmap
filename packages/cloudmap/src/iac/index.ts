// SPDX-License-Identifier: MIT

/**
 * `./iac` — Terraform and OpenTofu importers.
 *
 * Three documents are read: a raw `terraform.tfstate` (format version 4 only),
 * `terraform show -json` state and `terraform show -json <plan>`. Each yields a
 * `Snapshot` with `kind: 'declared'`, provenance `terraform-state` or
 * `terraform-plan` and `declared` relationships. The scrub runs inside the
 * parser, so a returned snapshot never carries a value the document marked
 * sensitive, a secret-shaped string or a non-allowlisted attribute.
 *
 * Four more documents are read beside them: a CloudFormation or SAM template
 * (`./cfn.js`), a CDK cloud assembly (`./cdk.js`, the same templates behind a
 * synth manifest) and a Pulumi `DeploymentV3` stack export (`./pulumi.js`).
 * They produce the same `TerraformImport` through the same builder, so the
 * scrub contract holds for every format; a Pulumi export made with
 * `--show-secrets` is refused outright rather than scrubbed.
 *
 * RAW HCL IS READ TOO, but it never becomes a snapshot. `./hcl.js` shapes the JSON an
 * out-of-process `hcl2json` emits into blueprint ROWS, because source code is an
 * assertion and not an observation (ADR-20): `count`, `for_each`, variables and modules
 * are unresolved until Terraform runs, so what a `.tf` file describes is unknown. The
 * engine therefore still ships no HCL parser and still reads JSON only; the CLI locates
 * and verifies the binary that does the conversion.
 */
export * from './types.js';
export * from './inframap-rules.js';
export {
  isRecord,
  parseArn,
  readBoolean,
  readPath,
  readState,
  readStateRaw,
  readString,
  readStringMap,
  readStrings,
  regionOfZone,
  sensitivePathsFromAttributeList,
  sensitivePathsFromMirror,
} from './attributes.js';
export type { ArnParts } from './attributes.js';
export { TF_ADDRESS_PREFIX, addressId, displayName } from './resource.js';
export type { BuildContext, Containment, ResourceDraft } from './resource.js';
export { buildAliasIndex, containmentOf, referenceContainments, referenceEdges, referencedAddress, resolveAddress, resolveReference } from './edges.js';
export type { AliasIndex, ContainmentHint, ReferenceTarget } from './edges.js';
export { referenceContainmentRule, referenceEdgeRule } from './references.js';
export type { ReferenceContainmentRule, ReferenceEdgeRule } from './references.js';
export { UNKNOWN_ACCOUNT, buildSnapshot } from './build.js';
export { assertTfstateV4, importTfstateV4, readTfstateV4 } from './tfstate-v4.js';
export type { TfstateV4 } from './tfstate-v4.js';
export { assertShowFormatVersion, importTfShowState, readModule, readShowState, stripIndex } from './tf-show-state.js';
export { importTfShowPlan, planActionKind, readChanges, readConfiguration } from './tf-show-plan.js';
export { CFN_REFERENCE_ATTRIBUTES, CFN_SCHEMA, SAM_ALIASES, cfnBuildInput, importCfn, normaliseProperties, parseCfnTemplate, readCfnTemplate, snakeCase } from './cfn.js';
export type { CfnRead, CfnReadOptions } from './cfn.js';
export {
  PULUMI_SECRET_SIG_KEY,
  PULUMI_SECRET_SIG_VALUE,
  assertNoPlaintextSecrets,
  assertPulumiDeployment,
  findPlaintextSecret,
  importPulumi,
  readPulumiDeployment,
} from './pulumi.js';
export type { PulumiDeployment, PulumiRead } from './pulumi.js';
export { importCdk, importCdkAssembly, parseCdkEnvironment, readCdkAssembly } from './cdk.js';
export type { CdkAssembly, CdkEnvironment, CdkStack } from './cdk.js';
export {
  HCL_UNRESOLVED_KINDS,
  declaredReferences,
  importHcl,
  instanceOfBlock,
  isUnresolvedExpression,
  literalProviderRegion,
  readHclBlocks,
  readHclDataBlocks,
  readHclModuleBlocks,
  referencesInExpression,
  unresolvedOfBlock,
} from './hcl.js';
export type { HclBlock, HclFile, HclOptions, HclRead, HclUnresolved, HclUnresolvedKind } from './hcl.js';
export { detectTerraformDocument, importTerraform } from './detect.js';
export type { TerraformDocumentKind } from './detect.js';
export * from './opentofu.js';
