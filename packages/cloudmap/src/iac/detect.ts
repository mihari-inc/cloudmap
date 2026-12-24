// SPDX-License-Identifier: MIT

/** Tells the three accepted Terraform documents apart and dispatches to the right reader. */
import { CloudmapError } from '../errors.js';
import { isRecord } from './attributes.js';
import { importTfShowPlan } from './tf-show-plan.js';
import { importTfShowState } from './tf-show-state.js';
import { importTfstateV4 } from './tfstate-v4.js';
import type { ImportOptions, TerraformImport } from './types.js';
import { E_IAC_FORMAT_UNKNOWN } from './types.js';

/** The documents `importTerraform()` accepts. */
export type TerraformDocumentKind = 'tfstate' | 'show-state' | 'show-plan';

/**
 * Sniffs a parsed JSON document: a raw state has a numeric `version`, a
 * `terraform show -json` document a string `format_version`, and a plan
 * additionally `resource_changes` or `planned_values`. Returns `undefined`
 * when it is none of them — the *version* of a recognised format is checked
 * later, by the reader, so a v3 state is still reported as a state file.
 */
export const detectTerraformDocument = (input: unknown): TerraformDocumentKind | undefined => {
  if (!isRecord(input)) return undefined;
  if (typeof input['format_version'] === 'string') {
    if (input['resource_changes'] !== undefined || input['planned_values'] !== undefined) return 'show-plan';
    return input['values'] === undefined ? undefined : 'show-state';
  }
  return typeof input['version'] === 'number' ? 'tfstate' : undefined;
};

/** Parses any of the three documents; throws `E_IAC_FORMAT_UNKNOWN` when the shape matches none. */
export const importTerraform = async (input: unknown, options: ImportOptions = {}): Promise<TerraformImport> => {
  switch (detectTerraformDocument(input)) {
    case 'tfstate':
      return importTfstateV4(input, options);
    case 'show-state':
      return importTfShowState(input, options);
    case 'show-plan':
      return importTfShowPlan(input, options);
    case undefined:
      throw new CloudmapError(
        E_IAC_FORMAT_UNKNOWN,
        'Unrecognised document: expected a raw tfstate (numeric "version") or `terraform show -json` output (string "format_version")',
      );
  }
};
