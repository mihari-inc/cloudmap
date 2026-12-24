// SPDX-License-Identifier: MIT

/**
 * OpenTofu support. `tofu show -json` and the state file OpenTofu writes are
 * byte-identical to Terraform's (same `version: 4` envelope, same
 * `format_version` 1.x documents), so this module is aliases only — there is
 * deliberately no second implementation to drift.
 */
export { importTerraform as importOpenTofu, detectTerraformDocument as detectOpenTofuDocument } from './detect.js';
export type { TerraformDocumentKind as OpenTofuDocumentKind } from './detect.js';
export { importTfstateV4 as importTofuState } from './tfstate-v4.js';
export { importTfShowState as importTofuShowState } from './tf-show-state.js';
export { importTfShowPlan as importTofuShowPlan } from './tf-show-plan.js';
