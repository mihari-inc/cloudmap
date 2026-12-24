// SPDX-License-Identifier: MIT

/**
 * CDK cloud assembly reader (`cdk synth --output`).
 *
 * An assembly is a directory: `manifest.json` lists artifacts, and every
 * `aws:cloudformation:stack` artifact points at the CloudFormation template CDK
 * synthesised for it. The manifest is read through
 * `@aws-cdk/cloud-assembly-schema`, the package CDK itself validates it with, so
 * a hand-edited or future-versioned assembly is rejected here rather than
 * misread; the templates then go through the CloudFormation reader, which means
 * a CDK import is scrubbed by exactly the same passes.
 *
 * Nothing is deployed at synth time, so — as for a bare template — the logical
 * id is the identity. It is prefixed with the stack artifact id, because two
 * stacks of one app routinely hold the same logical id.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { ArtifactType, Manifest } from '@aws-cdk/cloud-assembly-schema';
import type { ArtifactManifest, AssemblyManifest } from '@aws-cdk/cloud-assembly-schema';

import { CloudmapError } from '../errors.js';
import { isRecord } from './attributes.js';
import { buildSnapshot } from './build.js';
import { cfnBuildInput, readCfnTemplate } from './cfn.js';
import type { CfnRead } from './cfn.js';
import type { ImportOptions, TerraformImport } from './types.js';
import { E_CDK_INVALID } from './types.js';

/** The account and region an artifact declares, once `aws://unknown-account/...` is discarded. */
export interface CdkEnvironment {
  readonly account?: string;
  readonly region?: string;
}

/** One `aws:cloudformation:stack` artifact and the template it points at. */
export interface CdkStack {
  readonly id: string;
  readonly templateFile: string;
  readonly environment: CdkEnvironment;
  readonly template: Record<string, unknown>;
}

/** A cloud assembly, read from disk. */
export interface CdkAssembly {
  readonly directory: string;
  readonly version: string;
  readonly stacks: readonly CdkStack[];
}

const invalid = (message: string, cause?: unknown): CloudmapError =>
  new CloudmapError(E_CDK_INVALID, message, cause === undefined ? undefined : { cause });

const UNKNOWN_SEGMENT = /^unknown-/;

/** `aws://000000000000/eu-west-1` → its parts; CDK's `unknown-account` placeholders are dropped. */
export const parseCdkEnvironment = (value: unknown): CdkEnvironment => {
  if (typeof value !== 'string') return {};
  const [, rest] = value.split('://');
  const [account = '', region = ''] = (rest ?? '').split('/');
  return {
    ...(account === '' || UNKNOWN_SEGMENT.test(account) ? {} : { account }),
    ...(region === '' || UNKNOWN_SEGMENT.test(region) ? {} : { region }),
  };
};

const templateFileOf = (artifact: ArtifactManifest): string | undefined => {
  const properties: unknown = artifact.properties;
  if (!isRecord(properties)) return undefined;
  const file = properties['templateFile'];
  return typeof file === 'string' && file !== '' ? file : undefined;
};

const nestedDirectoryOf = (artifact: ArtifactManifest): string | undefined => {
  const properties: unknown = artifact.properties;
  if (!isRecord(properties)) return undefined;
  const directory = properties['directoryName'];
  return typeof directory === 'string' && directory !== '' ? directory : undefined;
};

const readTemplate = (directory: string, file: string, stackId: string): Record<string, unknown> => {
  const path = join(directory, file);
  const parsed = ((): unknown => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as unknown;
    } catch (cause) {
      throw invalid(`Cannot read the template of stack "${stackId}" (${file}): ${(cause as Error).message}`, cause);
    }
  })();
  if (!isRecord(parsed)) throw invalid(`The template of stack "${stackId}" (${file}) is not a JSON object`);
  return parsed;
};

const loadManifest = (directory: string): AssemblyManifest => {
  try {
    return Manifest.loadAssemblyManifest(join(directory, 'manifest.json'));
  } catch (cause) {
    throw invalid(`Not a CDK cloud assembly: ${join(directory, 'manifest.json')} is missing or invalid — ${(cause as Error).message}`, cause);
  }
};

/** Deepest nesting a stage-in-a-stage app is followed to, so a cyclic `directoryName` cannot spin. */
const MAX_NESTING = 8;

const readAt = (directory: string, depth: number): CdkAssembly => {
  const manifest = loadManifest(directory);
  const artifacts = Object.entries(manifest.artifacts ?? {});
  const own = artifacts.flatMap(([id, artifact]) => {
    if (artifact.type !== ArtifactType.AWS_CLOUDFORMATION_STACK) return [];
    const templateFile = templateFileOf(artifact);
    if (templateFile === undefined) return [];
    return [
      {
        id,
        templateFile,
        environment: parseCdkEnvironment(artifact.environment),
        template: readTemplate(directory, templateFile, id),
      },
    ];
  });
  // A stage synthesises into its own sub-assembly; its stacks belong to the app.
  const nested =
    depth >= MAX_NESTING
      ? []
      : artifacts.flatMap(([, artifact]) => {
          if (artifact.type !== ArtifactType.NESTED_CLOUD_ASSEMBLY) return [];
          const sub = nestedDirectoryOf(artifact);
          return sub === undefined ? [] : readAt(join(directory, sub), depth + 1).stacks;
        });
  return { directory, version: manifest.version, stacks: [...own, ...nested] };
};

/** Reads the manifest and every stack template of a cloud assembly directory. */
export const readCdkAssembly = (directory: string): CdkAssembly =>
  readAt(isAbsolute(directory) ? directory : resolve(directory), 0);

/** The one environment every stack agrees on, so rows without an ARN still get a real account. */
const sharedEnvironment = (stacks: readonly CdkStack[]): CdkEnvironment => {
  const pick = (key: keyof CdkEnvironment): string | undefined => {
    const values = new Set(stacks.map((stack) => stack.environment[key]).filter((v): v is string => v !== undefined));
    return values.size === 1 ? Array.from(values)[0] : undefined;
  };
  const account = pick('account');
  const region = pick('region');
  return { ...(account === undefined ? {} : { account }), ...(region === undefined ? {} : { region }) };
};

/** Imports an already-read assembly; every stack is one address prefix. */
export const importCdkAssembly = async (assembly: CdkAssembly, options: ImportOptions = {}): Promise<TerraformImport> => {
  const reads: readonly CfnRead[] = assembly.stacks.map((stack) => readCfnTemplate(stack.template, { prefix: stack.id }));
  const environment = sharedEnvironment(assembly.stacks);
  const merged: ImportOptions = {
    ...options,
    ...(options.account === undefined && environment.account !== undefined ? { account: environment.account } : {}),
    ...(options.region === undefined && environment.region !== undefined ? { region: environment.region } : {}),
    ...(options.ref === undefined ? { ref: `cdk@${assembly.version}` } : {}),
  };
  return buildSnapshot(cfnBuildInput(reads), merged);
};

/** Reads a `cdk synth` output directory and imports it into a `declared` snapshot. */
export const importCdk = async (directory: string, options: ImportOptions = {}): Promise<TerraformImport> =>
  importCdkAssembly(readCdkAssembly(directory), options);
