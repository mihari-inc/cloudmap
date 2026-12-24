// SPDX-License-Identifier: MIT

/**
 * Pulumi stack export reader (`DeploymentV3`).
 *
 * A deployment is a state file, so unlike a CloudFormation template it carries
 * real identifiers: `outputs.arn` gives the row the identity a live AWS scan
 * would report, and the rows merge. `dependencies` and `propertyDependencies`
 * are the wiring, the latter naming the property a dependency was written in —
 * the same fact `configuration.*.expressions` carries in a Terraform plan.
 *
 * **A deployment exported with `--show-secrets` is refused whole.** Such a file
 * holds decrypted secrets in the clear; scrubbing the parts we recognise and
 * importing the rest would teach the operator that sharing it was fine. It is
 * not: the remedy is to re-export without the flag and rotate what leaked.
 */
import { CloudmapError } from '../errors.js';
import { isRecord } from './attributes.js';
import { buildSnapshot } from './build.js';
import { snakeCase } from './cfn.js';
import type { SensitivePath } from '../scrub/index.js';
import type { BuildInput, DeclaredReference, ImportOptions, TerraformImport, TfAttributes, TfInstance } from './types.js';
import { E_PULUMI_INVALID, E_PULUMI_PLAINTEXT_SECRETS } from './types.js';

/** The key Pulumi stamps on a serialised secret, and the value that marks it as one. */
export const PULUMI_SECRET_SIG_KEY = '4dabf18193072939515e22adb298388d';
/** Value of {@link PULUMI_SECRET_SIG_KEY} on a secret node. */
export const PULUMI_SECRET_SIG_VALUE = '1b47061264138c4ac30d75fd1eb44270';

/** Shape of a stack export, as far as the importer needs it. */
export interface PulumiDeployment {
  readonly manifest?: { readonly version?: string };
  readonly resources?: readonly unknown[];
}

const invalid = (message: string): CloudmapError => new CloudmapError(E_PULUMI_INVALID, message);

/** `true` for a serialised Pulumi secret, whether it holds ciphertext or plaintext. */
const isSecretNode = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && value[PULUMI_SECRET_SIG_KEY] === PULUMI_SECRET_SIG_VALUE;

/**
 * Unwraps a checkpoint (`{version, deployment}`) or takes a bare deployment.
 * Throws `E_PULUMI_INVALID` for anything else; the *secret* check runs after,
 * so an unreadable file is never reported as a leaking one.
 */
export const assertPulumiDeployment = (input: unknown): PulumiDeployment => {
  if (!isRecord(input)) throw invalid('Not a Pulumi stack export: expected a JSON object');
  const inner = isRecord(input['deployment']) ? input['deployment'] : input;
  if (!Array.isArray(inner['resources'])) {
    throw invalid('Not a Pulumi stack export: no `deployment.resources` array (run `pulumi stack export`)');
  }
  const version = input['version'];
  if (typeof version === 'number' && version !== 3) {
    throw invalid(`Unsupported Pulumi checkpoint version ${version}: only version 3 (DeploymentV3) is read.`);
  }
  return inner as unknown as PulumiDeployment;
};

/** Where a plaintext secret was found; the value itself is never carried. */
interface Leak {
  readonly urn: string;
  readonly property: string;
}

const urnOf = (resource: Record<string, unknown>): string => (typeof resource['urn'] === 'string' ? resource['urn'] : '<unknown resource>');

/** Depth-first hunt for a secret node that holds `plaintext` — what `--show-secrets` writes. */
const plaintextNode = (value: unknown, path: readonly string[]): string | undefined => {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const hit = plaintextNode(item, [...path, String(index)]);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if (isSecretNode(value) && Object.prototype.hasOwnProperty.call(value, 'plaintext')) return path.join('.');
  for (const [key, child] of Object.entries(value)) {
    const hit = plaintextNode(child, [...path, key]);
    if (hit !== undefined) return hit;
  }
  return undefined;
};

/** Output names the export itself declares secret. */
const declaredSecretNames = (resource: Record<string, unknown>): readonly string[] =>
  Array.isArray(resource['additionalSecretOutputs'])
    ? resource['additionalSecretOutputs'].filter((name): name is string => typeof name === 'string')
    : [];

/**
 * A declared-secret output written as a bare value is the second face of the
 * same export: the encryption wrapper is gone, so the value is in the clear.
 */
const bareSecretOutput = (resource: Record<string, unknown>): string | undefined => {
  const outputs = isRecord(resource['outputs']) ? resource['outputs'] : {};
  return declaredSecretNames(resource).find(
    (name) => Object.prototype.hasOwnProperty.call(outputs, name) && !isSecretNode(outputs[name]),
  );
};

/** The first plaintext secret of a deployment, or `undefined` when it is safe to read. */
export const findPlaintextSecret = (deployment: PulumiDeployment): Leak | undefined => {
  for (const entry of deployment.resources ?? []) {
    if (!isRecord(entry)) continue;
    const bare = bareSecretOutput(entry);
    if (bare !== undefined) return { urn: urnOf(entry), property: bare };
    const node = plaintextNode(entry['outputs'], []) ?? plaintextNode(entry['inputs'], []);
    if (node !== undefined) return { urn: urnOf(entry), property: node };
  }
  return undefined;
};

/**
 * Refuses a deployment that carries decrypted secrets. The message names the
 * flag that produced it and where the leak sits — never the value, which would
 * only copy the secret into a log.
 */
export const assertNoPlaintextSecrets = (deployment: PulumiDeployment): void => {
  const leak = findPlaintextSecret(deployment);
  if (leak === undefined) return;
  throw new CloudmapError(
    E_PULUMI_PLAINTEXT_SECRETS,
    'Refusing this Pulumi export: it was produced with `--show-secrets` and holds decrypted secrets in the clear ' +
      `(${leak.urn} property "${leak.property}"). Re-export with plain \`pulumi stack export\`, ` +
      'and rotate every secret of the stack — the file has left its vault.',
  );
};

/** Engine bookkeeping rows, not cloud objects: they carry no provider type to resolve. */
const isEngineType = (type: string): boolean => type.startsWith('pulumi:providers:') || type.startsWith('pulumi:pulumi:');

/** `urn:pulumi:prod::proj::aws:ec2/vpc:Vpc::main` → `main`. */
const nameOfUrn = (urn: string): string => {
  const segments = urn.split('::');
  const last = segments[segments.length - 1];
  return last === undefined || last === '' ? urn : last;
};

/** Top-level output keys in snake_case, so the builder's path tables read a Pulumi row as they read a Terraform one. */
const normaliseOutputs = (outputs: unknown): TfAttributes =>
  isRecord(outputs) ? Object.fromEntries(Object.entries(outputs).map(([key, value]) => [snakeCase(key), value])) : {};

/** Paths pass 0 strips: what the export itself declares secret, under the normalised key. */
const sensitivePathsOf = (resource: Record<string, unknown>): readonly SensitivePath[] =>
  declaredSecretNames(resource).map((name) => [snakeCase(name)]);

const dependenciesOf = (resource: Record<string, unknown>): readonly string[] =>
  Array.isArray(resource['dependencies']) ? resource['dependencies'].filter((urn): urn is string => typeof urn === 'string') : [];

/** `propertyDependencies` → one {@link DeclaredReference} per property and target. */
const referencesOf = (resource: Record<string, unknown>, from: string): readonly DeclaredReference[] => {
  const map = resource['propertyDependencies'];
  if (!isRecord(map)) return [];
  return Object.entries(map).flatMap(([property, targets]) =>
    (Array.isArray(targets) ? targets : [])
      .filter((urn): urn is string => typeof urn === 'string' && urn !== from)
      .map((urn) => ({ from, to: urn, attribute: snakeCase(property) })),
  );
};

/** What {@link readPulumiDeployment} produces. */
export interface PulumiRead {
  readonly instances: readonly TfInstance[];
  readonly references: readonly DeclaredReference[];
}

/**
 * Every custom resource of a deployment, in file order. Component resources
 * (`custom: false`) and the engine's own rows are skipped: they are grouping
 * constructs, not objects any provider would report.
 */
export const readPulumiDeployment = (deployment: PulumiDeployment): PulumiRead => {
  const entries = (deployment.resources ?? []).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const { urn, type } = entry;
    if (typeof urn !== 'string' || typeof type !== 'string') return [];
    if (entry['custom'] !== true || isEngineType(type)) return [];
    const instance: TfInstance = {
      address: urn,
      configAddress: urn,
      module: '',
      type,
      name: nameOfUrn(urn),
      indexKey: null,
      attributes: normaliseOutputs(isRecord(entry['outputs']) ? entry['outputs'] : entry['inputs']),
      sensitivePaths: sensitivePathsOf(entry),
      dependencies: dependenciesOf(entry),
    };
    return [{ instance, references: referencesOf(entry, urn) }];
  });
  return { instances: entries.map((e) => e.instance), references: entries.flatMap((e) => e.references) };
};

const refOf = (deployment: PulumiDeployment): string | undefined => {
  const version = deployment.manifest?.version;
  return typeof version === 'string' && version !== '' ? `pulumi@${version}` : undefined;
};

/** Parses a Pulumi `DeploymentV3` stack export into a `declared` snapshot. */
export const importPulumi = async (input: unknown, options: ImportOptions = {}): Promise<TerraformImport> => {
  const deployment = assertPulumiDeployment(input);
  assertNoPlaintextSecrets(deployment);
  const read = readPulumiDeployment(deployment);
  const ref = refOf(deployment);
  const build: BuildInput = {
    instances: read.instances,
    references: read.references,
    source: 'pulumi',
    format: 'pulumi',
    ...(ref === undefined ? {} : { ref }),
  };
  return buildSnapshot(build, options);
};
