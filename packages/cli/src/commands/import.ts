// SPDX-License-Identifier: MIT

/**
 * `cloudmap import tf|cfn|pulumi|cdk|hcl` — reads an infrastructure-as-code document
 * from disk and writes a `declared` snapshot. No credential, no network call and
 * no provider package is involved: the document on disk is the only input.
 *
 * `hcl` IS THE ODD ONE OUT and writes a BLUEPRINT, never a snapshot (ADR-20): raw `.tf`
 * files resolve nothing, so they can only support "someone wrote this down". It lives in
 * `./import-hcl.js`, needs `--blueprint` explicitly, and is documented last on purpose —
 * for Terraform, `--plan` is the recommended source, `--state` next, raw HCL last.
 *
 * Every target follows the same shape: one positional naming the format, exactly
 * one input flag naming the file (or, for CDK, the `cdk synth` directory), and
 * the shared `--format` / `-o` / `--ref` options.
 *
 * A plan's verbs stay **beside** the snapshot (the v1 schema has no field for
 * them), so they are summarised on stderr and never leak into the document.
 *
 * `--format svg|png` is the documented one-step convenience: it lays the
 * imported snapshot out and renders it with the default view, so a plan becomes
 * a diagram in one command. `--format json` (the default) writes the snapshot.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { readFile } from 'node:fs/promises';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Snapshot } from '@mihari/cloudmap';
import { importCdk, importCfn, importPulumi, importTfShowPlan, importTfShowState, importTfstateV4 } from '@mihari/cloudmap/iac';
import type { ImportOptions, TerraformImport } from '@mihari/cloudmap/iac';

import type { CliCommand } from '../command.js';
import { TOOLS_MANIFEST } from './doctor.js';
import { runHclImport } from './import-hcl.js';
import { CliError } from '../errors.js';
import { assertExportable, writeScene } from '../export.js';
import { readJsonFile, writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { describeLayout, sceneOfSnapshot } from '../scene.js';
import { EXIT_OK, EXIT_PARTIAL } from '../usage.js';

/** More than one, or none, of `--state` / `--show` / `--plan`. */
export const E_IMPORT_INPUT = 'E_IMPORT_INPUT';
/** The import target is not one this build knows. */
export const E_IMPORT_TARGET = 'E_IMPORT_TARGET';
/** `--format` is not one this command writes. */
export const E_IMPORT_FORMAT = 'E_IMPORT_FORMAT';

/** The snapshot itself (`json`) or the diagram it draws. */
export const IMPORT_FORMATS: readonly string[] = Object.freeze(['json', 'svg', 'png']);

type Importer = (input: never, options?: ImportOptions) => Promise<TerraformImport>;

/** How the named path reaches the importer: parsed JSON, raw text, or the path itself. */
type InputKind = 'json' | 'text' | 'path';

/** One input flag of one target. */
interface ImportInput {
  readonly flag: string;
  readonly kind: InputKind;
  readonly importer: Importer;
  readonly label: string;
}

/** One table row, typed so `kind` stays the union `Object.freeze` would widen to `string`. */
const input = (flag: string, kind: InputKind, importer: Importer, label: string): ImportInput =>
  Object.freeze({ flag, kind, importer, label });

/**
 * Every input the build ships, keyed first by target then by flag name. The
 * table is the single source of truth: the help text, the "pass exactly one of"
 * message and the dispatch all read it, so a new format is one entry.
 */
const INPUTS: Readonly<Record<string, Readonly<Record<string, ImportInput>>>> = Object.freeze({
  tf: Object.freeze({
    state: input('--state', 'json', importTfstateV4 as Importer, 'terraform.tfstate (v4)'),
    show: input('--show', 'json', importTfShowState as Importer, 'terraform show -json (state)'),
    plan: input('--plan', 'json', importTfShowPlan as Importer, 'terraform show -json (plan)'),
  }),
  cfn: Object.freeze({
    template: input('--template', 'text', importCfn as Importer, 'CloudFormation / SAM template'),
  }),
  pulumi: Object.freeze({
    export: input('--export', 'json', importPulumi as Importer, 'Pulumi stack export (DeploymentV3)'),
  }),
  cdk: Object.freeze({
    assembly: input('--assembly', 'path', importCdk as Importer, 'CDK cloud assembly'),
  }),
});

/** The target that writes a blueprint instead of a snapshot; see `./import-hcl.js`. */
export const BLUEPRINT_TARGET = 'hcl';

/** Import targets this build ships, snapshot targets first and the blueprint one last. */
export const IMPORT_TARGETS: readonly string[] = Object.freeze([...Object.keys(INPUTS), BLUEPRINT_TARGET]);

/** Every input flag of every target, for the argument parser. */
const INPUT_KEYS: readonly string[] = Object.freeze(
  Array.from(new Set(Object.values(INPUTS).flatMap((target) => Object.keys(target)))),
);

const meta = {
  name: 'import',
  description: 'Import Terraform / OpenTofu, CloudFormation / SAM, CDK or Pulumi into a snapshot, or raw HCL into a blueprint',
};

const args = {
  target: { type: 'positional', description: `What to import (${IMPORT_TARGETS.join(', ')}); hcl writes a blueprint, the rest write a snapshot`, valueHint: 'tf' },
  state: { type: 'string', description: 'tf: path to a raw terraform.tfstate (format version 4) — resolved, possibly stale' },
  show: { type: 'string', description: 'tf: path to `terraform show -json` state output' },
  plan: { type: 'string', description: 'tf: path to `terraform show -json <planfile>` output — RECOMMENDED: Terraform resolved it' },
  template: { type: 'string', description: 'cfn: path to a CloudFormation / SAM template (YAML or JSON)' },
  export: { type: 'string', description: 'pulumi: path to a `pulumi stack export` document' },
  assembly: { type: 'string', description: 'cdk: path to a `cdk synth` output directory' },
  format: { type: 'string', description: `Output format (${IMPORT_FORMATS.join('|')}); json is the snapshot`, default: 'json' },
  out: { type: 'string', alias: 'o', description: 'Write the document here instead of stdout' },
  ref: { type: 'string', description: 'Commit sha or serial recorded as Snapshot.ref (blueprint: seededFrom.ref)' },
  dir: { type: 'string', description: 'hcl: directory of .tf files — LAST RESORT: nothing in raw source is resolved' },
  blueprint: { type: 'boolean', default: false, description: 'hcl: required — raw source can only produce a blueprint, never a snapshot' },
  name: { type: 'string', description: 'hcl: name of the blueprint the import authors' },
  slug: { type: 'string', description: 'hcl: blueprint slug; derived from the name when absent' },
  grid: { type: 'boolean', default: false, description: 'hcl: skip the seed-time layout pass and store the deterministic grid' },
  allowUnverifiedTool: { type: 'boolean', default: false, description: `hcl: run hcl2json even though ${TOOLS_MANIFEST} pins no sha256 for it` },
} satisfies ArgsDef;

/** The single input flag of `target`, or a {@link CliError} naming the conflict. */
const chooseInput = (target: string, parsed: Readonly<Record<string, unknown>>): ImportInput & { readonly path: string } => {
  const inputs = INPUTS[target] ?? {};
  const flags = Object.values(inputs).map((entry) => entry.flag).join(', ');
  const given = Object.keys(inputs).filter((key) => typeof parsed[key] === 'string');
  const [only] = given;
  const strays = INPUT_KEYS.filter((key) => typeof parsed[key] === 'string' && inputs[key] === undefined);
  if (strays.length > 0) {
    throw new CliError(E_IMPORT_INPUT, `--${strays[0] ?? ''} belongs to another import target; ${target} reads ${flags}`);
  }
  if (given.length !== 1 || only === undefined) {
    throw new CliError(
      E_IMPORT_INPUT,
      given.length === 0 ? `pass exactly one of ${flags}` : `pass only one of ${flags} (got ${given.length})`,
    );
  }
  return { ...(inputs[only] as ImportInput), path: parsed[only] as string };
};

/** Hands the importer what its format reads: a parsed document, the file's text, or the path. */
const readInput = async (input: ImportInput & { readonly path: string }): Promise<unknown> => {
  switch (input.kind) {
    case 'json':
      return readJsonFile(input.path);
    case 'text':
      return readFile(input.path, 'utf8');
    case 'path':
      return input.path;
  }
};

/** `4 create, 1 update, 2 delete` — the plan verbs, counted. */
const planSummary = (result: TerraformImport): string | undefined => {
  if (result.plan === undefined) return undefined;
  const counts = result.plan.changes.reduce<Record<string, number>>(
    (acc, change) => ({ ...acc, [change.action]: (acc[change.action] ?? 0) + 1 }),
    {},
  );
  const parts = Object.keys(counts)
    .sort()
    .map((action) => `${String(counts[action])} ${action}`);
  return parts.length === 0 ? 'no planned change' : parts.join(', ');
};

const summarise = (snapshot: Snapshot, result: TerraformImport, source: string, io: CliIo): void => {
  note(io, `imported ${snapshot.resources.length} resources and ${snapshot.relationships.length} relationships from ${source}`);
  if (result.redactions.length > 0) note(io, `scrub removed ${result.redactions.length} field(s) before writing`);
  const plan = planSummary(result);
  if (plan !== undefined) note(io, `plan: ${plan}`);
  for (const row of snapshot.coverage.filter((entry) => entry.status !== 'ok')) {
    note(io, `coverage ${row.service}: ${row.status}${row.error === undefined ? '' : ` (${row.error})`}`);
  }
};

/** Writes the imported snapshot, or the diagram it draws when `--format` asks for one. */
const emit = async (snapshot: Snapshot, format: string, out: string | undefined, io: CliIo): Promise<void> => {
  if (format === 'json') {
    await writeText(out, `${JSON.stringify(snapshot, null, 2)}\n`, io);
    return;
  }
  const laid = await sceneOfSnapshot(snapshot);
  if (laid.stats !== undefined) note(io, describeLayout(laid.stats));
  await writeScene(format, laid.scene, out, laid.snapshotId, io);
};

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const target = parsed.target ?? '';
  if (INPUTS[target] === undefined && target !== BLUEPRINT_TARGET) {
    throw new CliError(
      E_IMPORT_TARGET,
      `unknown import target "${target}"; this build imports ${IMPORT_TARGETS.join(', ')}`,
    );
  }
  if (target === BLUEPRINT_TARGET) {
    const parsedRecord = parsed as unknown as Readonly<Record<string, unknown>>;
    return await runHclImport(
      {
        strays: INPUT_KEYS.filter((key) => typeof parsedRecord[key] === 'string').map((key) => `--${key}`),
        ...(parsed.format === undefined ? {} : { format: parsed.format }),
        dir: parsed.dir,
        blueprint: parsed.blueprint,
        name: parsed.name,
        slug: parsed.slug,
        ref: parsed.ref,
        grid: parsed.grid,
        out: parsed.out,
        allowUnverifiedTool: parsed.allowUnverifiedTool,
      },
      io,
    );
  }
  const format = parsed.format ?? 'json';
  if (!IMPORT_FORMATS.includes(format)) {
    throw new CliError(E_IMPORT_FORMAT, `unknown --format "${format}"; import writes ${IMPORT_FORMATS.join(', ')}`);
  }
  if (format !== 'json') assertExportable(format, parsed.out);

  const chosen = chooseInput(target, parsed as unknown as Readonly<Record<string, unknown>>);
  const { label, path } = chosen;
  const options: ImportOptions = parsed.ref === undefined ? {} : { ref: parsed.ref };
  const result = await chosen.importer((await readInput(chosen)) as never, options);
  const snapshot = validateSnapshot(result.snapshot);

  await emit(snapshot, format, parsed.out, io);
  summarise(snapshot, result, `${path} (${label})`, io);

  return snapshot.coverage.some((row) => row.status !== 'ok') ? EXIT_PARTIAL : EXIT_OK;
};

/** The `import` command. */
export const command: CliCommand = { meta, args, execute };
