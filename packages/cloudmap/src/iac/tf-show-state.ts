// SPDX-License-Identifier: MIT

/**
 * `terraform show -json` state reader (`format_version` 1.x).
 *
 * The document nests modules: `values.root_module` carries `resources[]` and
 * `child_modules[]`, each child the same shape, and the walk below is the only
 * place that recursion lives — the plan reader reuses it for `planned_values`
 * and `prior_state`.
 */
import { CloudmapError } from '../errors.js';
import { isRecord, sensitivePathsFromMirror } from './attributes.js';
import { buildSnapshot } from './build.js';
import type { BuildInput, ImportOptions, TerraformImport, TfAttributes, TfInstance } from './types.js';
import { E_TF_SHOW_INVALID, E_TF_SHOW_VERSION_UNSUPPORTED, SUPPORTED_SHOW_FORMAT_MAJOR } from './types.js';

/** `aws_subnet.private[0]` → `aws_subnet.private`. */
export const stripIndex = (address: string): string => {
  const bracket = address.lastIndexOf('[');
  return bracket === -1 || !address.endsWith(']') ? address : address.slice(0, bracket);
};

/**
 * Rejects any `format_version` outside the `1.x` family with
 * `E_TF_SHOW_VERSION_UNSUPPORTED`; a missing field is treated as `1.0`, which
 * is what Terraform 0.12 emitted.
 */
export const assertShowFormatVersion = (input: unknown): Record<string, unknown> => {
  if (!isRecord(input)) throw new CloudmapError(E_TF_SHOW_INVALID, 'Not a `terraform show -json` document: expected a JSON object');
  const version = input['format_version'];
  if (version === undefined) return input;
  if (typeof version !== 'string' || version.split('.')[0] !== SUPPORTED_SHOW_FORMAT_MAJOR) {
    throw new CloudmapError(
      E_TF_SHOW_VERSION_UNSUPPORTED,
      `Unsupported \`terraform show -json\` format_version ${JSON.stringify(version)}: only ${SUPPORTED_SHOW_FORMAT_MAJOR}.x is read.`,
    );
  }
  return input;
};

const moduleAddress = (value: unknown): string => (typeof value === 'string' ? value : '');

const dependsOn = (value: unknown, module: string): readonly string[] => {
  const list = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  return module === '' ? list : list.flatMap((address) => [`${module}.${address}`, address]);
};

const readResource = (entry: unknown, module: string): readonly TfInstance[] => {
  if (!isRecord(entry) || entry['mode'] !== 'managed') return [];
  const { address, type, name } = entry;
  if (typeof address !== 'string' || typeof type !== 'string' || typeof name !== 'string') return [];
  if (!isRecord(entry['values'])) return [];
  const index = entry['index'];
  return [
    {
      address,
      configAddress: stripIndex(address),
      module,
      type,
      name,
      indexKey: typeof index === 'string' || typeof index === 'number' ? index : null,
      attributes: entry['values'] as TfAttributes,
      sensitivePaths: sensitivePathsFromMirror(entry['sensitive_values']),
      dependencies: dependsOn(entry['depends_on'], module),
    },
  ];
};

/** Depth-first walk of a `root_module` / `child_modules` tree; unknown shapes yield nothing. */
export const readModule = (module: unknown, address = ''): readonly TfInstance[] => {
  if (!isRecord(module)) return [];
  const own = Array.isArray(module['resources']) ? module['resources'] : [];
  const children = Array.isArray(module['child_modules']) ? module['child_modules'] : [];
  return [
    ...own.flatMap((entry) => readResource(entry, address)),
    ...children.flatMap((child) => readModule(child, moduleAddress(isRecord(child) ? child['address'] : undefined))),
  ];
};

/** Every managed instance of a `terraform show -json` state document. */
export const readShowState = (document: Record<string, unknown>): readonly TfInstance[] => {
  const values = document['values'];
  if (!isRecord(values) || !isRecord(values['root_module'])) {
    throw new CloudmapError(E_TF_SHOW_INVALID, 'Missing `values.root_module`: this is not a `terraform show -json` state document');
  }
  return readModule(values['root_module']);
};

/** Parses `terraform show -json` state output into a `declared` snapshot. */
export const importTfShowState = async (input: unknown, options: ImportOptions = {}): Promise<TerraformImport> => {
  const document = assertShowFormatVersion(input);
  const terraformVersion = document['terraform_version'];
  const build: BuildInput = {
    instances: readShowState(document),
    source: 'terraform-state',
    ...(typeof terraformVersion === 'string' ? { ref: `terraform@${terraformVersion}` } : {}),
  };
  return buildSnapshot(build, options);
};
