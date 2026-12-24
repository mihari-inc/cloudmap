// SPDX-License-Identifier: MIT

/**
 * Raw `terraform.tfstate` reader — format version 4 only.
 *
 * Version 3 (Terraform ≤ 0.11) and any future version are rejected before a
 * single attribute is read, with a `CloudmapError` whose `code` says which:
 * `E_TFSTATE_VERSION_UNSUPPORTED`. `terraform state pull` on a v3 file upgrades
 * it to v4, which is the documented remedy.
 */
import { CloudmapError } from '../errors.js';
import { isRecord, sensitivePathsFromAttributeList } from './attributes.js';
import { buildSnapshot } from './build.js';
import type { BuildInput, ImportOptions, TerraformImport, TfAttributes, TfInstance } from './types.js';
import { E_TFSTATE_INVALID, E_TFSTATE_VERSION_UNSUPPORTED, SUPPORTED_TFSTATE_VERSION } from './types.js';

/** Shape of a tfstate v4 file, as far as the importer needs it. */
export interface TfstateV4 {
  readonly version: number;
  readonly terraform_version?: string;
  readonly serial?: number;
  readonly lineage?: string;
  readonly resources?: readonly unknown[];
}

const invalid = (message: string): CloudmapError => new CloudmapError(E_TFSTATE_INVALID, message);

/**
 * Checks the envelope and returns it typed. Throws
 * `E_TFSTATE_VERSION_UNSUPPORTED` for any version but 4 and
 * `E_TFSTATE_INVALID` when the document is not a state file at all.
 */
export const assertTfstateV4 = (input: unknown): TfstateV4 => {
  if (!isRecord(input)) throw invalid('Not a Terraform state document: expected a JSON object');
  const version = input['version'];
  if (typeof version !== 'number') throw invalid('Not a Terraform state document: missing numeric "version"');
  if (version !== SUPPORTED_TFSTATE_VERSION) {
    throw new CloudmapError(
      E_TFSTATE_VERSION_UNSUPPORTED,
      `Unsupported tfstate format version ${version}: only version ${SUPPORTED_TFSTATE_VERSION} is read. ` +
        (version < SUPPORTED_TFSTATE_VERSION
          ? 'Run `terraform state pull` with Terraform >= 0.12 to upgrade the file first.'
          : 'Export the state with `terraform show -json` instead.'),
    );
  }
  if (input['resources'] !== undefined && !Array.isArray(input['resources'])) throw invalid('"resources" must be an array');
  return input as unknown as TfstateV4;
};

const indexKeyOf = (value: unknown): string | number | null =>
  typeof value === 'string' || typeof value === 'number' ? value : null;

const suffix = (key: string | number | null): string =>
  key === null ? '' : typeof key === 'number' ? `[${key}]` : `["${key}"]`;

const dependenciesOf = (value: unknown, module: string): readonly string[] => {
  const list = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  return module === '' ? list : list.flatMap((address) => [`${module}.${address}`, address]);
};

const instancesOf = (entry: unknown): readonly TfInstance[] => {
  if (!isRecord(entry) || entry['mode'] !== 'managed') return [];
  const { type, name } = entry;
  if (typeof type !== 'string' || typeof name !== 'string') return [];
  const module = typeof entry['module'] === 'string' ? entry['module'] : '';
  const configAddress = `${module === '' ? '' : `${module}.`}${type}.${name}`;
  const instances = Array.isArray(entry['instances']) ? entry['instances'] : [];
  return instances.flatMap((instance) => {
    if (!isRecord(instance) || !isRecord(instance['attributes'])) return [];
    const indexKey = indexKeyOf(instance['index_key']);
    return [
      {
        address: `${configAddress}${suffix(indexKey)}`,
        configAddress,
        module,
        type,
        name,
        indexKey,
        attributes: instance['attributes'] as TfAttributes,
        sensitivePaths: sensitivePathsFromAttributeList(instance['sensitive_attributes']),
        dependencies: dependenciesOf(instance['dependencies'], module),
      },
    ];
  });
};

/** Every managed instance of a validated v4 state, in file order. */
export const readTfstateV4 = (state: TfstateV4): readonly TfInstance[] => (state.resources ?? []).flatMap(instancesOf);

const refOf = (state: TfstateV4): string | undefined =>
  state.lineage === undefined ? undefined : `${state.lineage}@${state.serial ?? 0}`;

/** Parses a raw `terraform.tfstate` (v4) into a `declared` snapshot. */
export const importTfstateV4 = async (input: unknown, options: ImportOptions = {}): Promise<TerraformImport> => {
  const state = assertTfstateV4(input);
  const build: BuildInput = {
    instances: readTfstateV4(state),
    source: 'terraform-state',
    ...(refOf(state) === undefined ? {} : { ref: refOf(state) as string }),
    ...(state.lineage === undefined ? {} : { lineage: state.lineage }),
  };
  return buildSnapshot(build, options);
};
