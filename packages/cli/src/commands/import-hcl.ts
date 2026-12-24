// SPDX-License-Identifier: MIT

/**
 * `cloudmap import hcl --blueprint` — raw Terraform SOURCE in, an authored document out.
 *
 * RANK THE ARTEFACTS HONESTLY. For the same estate there are three things to read, and
 * they are not equal:
 *
 *   1. `terraform show -json <planfile>` — RECOMMENDED. Terraform itself resolved the
 *      variables, expanded `count` and `for_each` and followed the modules; the document
 *      says what will exist, with its verbs.
 *   2. `terraform.tfstate` (or `terraform show -json` of state) — what Terraform believes
 *      already exists, resolved but possibly stale.
 *   3. RAW `.tf` FILES — LAST, and the weakest. Nothing is resolved: `count`, `for_each`,
 *      variables, locals, data sources and modules are all still expressions, so the SET
 *      of resources the files describe is genuinely unknown before Terraform runs.
 *
 * Because of (3) this target refuses `--format json` and every other snapshot output: a
 * snapshot asserts "this exists" and earns `firstSeenAt` / `lastSeenAt` the moment it
 * reaches a server. Source code supports only "someone wrote this down", which is a
 * `cloudmap.blueprint/v1` document (ADR-20). Hence `--blueprint`, required and explicit:
 * the operator states which kind of artefact they are producing before anything is read.
 *
 * THE PARSER IS EXTERNAL AND UNTRUSTED UNTIL PINNED. `hcl2json` runs out of process, is
 * verified against `tools.manifest.json` first, and is refused when it cannot be verified
 * unless `--allow-unverified-tool` is passed. Nothing is ever downloaded — see
 * `hcl-tool.ts`.
 */
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { seedBlueprint } from '@mihari/cloudmap/blueprint';
import type { Assumption } from '@mihari/cloudmap/blueprint';
import { importHcl } from '@mihari/cloudmap/iac';
import type { HclFile, HclRead, HclUnresolved } from '@mihari/cloudmap/iac';
import { layout } from '@mihari/cloudmap/layout';
import type { PositionMap } from '@mihari/cloudmap/layout';

import { CliError } from '../errors.js';
import { writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { describeLayout } from '../scene.js';
import { EXIT_OK } from '../usage.js';
import { ALLOW_UNVERIFIED_FLAG, readToolPin, resolveTool, runHcl2json } from './hcl-tool.js';

/** `--dir` was not given, or holds no `.tf` file. */
export const E_HCL_INPUT = 'E_HCL_INPUT';
/** The operator asked for a snapshot from source code. */
export const E_HCL_ARTEFACT = 'E_HCL_ARTEFACT';

/** Tool this target delegates the language to. */
export const HCL_TOOL = 'hcl2json';

/** Assumptions written before the rest is summarised in one line, so a large module stays readable. */
export const MAX_HCL_ASSUMPTIONS = 200;

/** Every `.tf` file of a directory, sorted — a Terraform module is a directory, not a file. */
export const readTerraformDirectory = async (directory: string): Promise<readonly string[]> => {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => {
    throw new CliError(E_HCL_INPUT, `cannot read ${directory}: pass --dir <directory holding .tf files>`);
  });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.tf'))
    .map((entry) => join(directory, entry.name))
    .sort();
  if (files.length === 0) throw new CliError(E_HCL_INPUT, `${directory} holds no .tf file; --dir names the directory of a Terraform module`);
  return files;
};

/** One unresolved record → the sentence a reader of the document needs. */
const sentence = (unresolved: HclUnresolved): { readonly label: string; readonly value: string } => {
  const where = basename(unresolved.file);
  switch (unresolved.kind) {
    case 'count':
      return {
        label: `${unresolved.address} declares count`,
        value:
          `count = ${unresolved.expression} (${where}). How many instances that is, is unknown until Terraform runs, so this one node stands for the ` +
          `whole set: expanding it here would invent identities nothing ever observed.`,
      };
    case 'for_each':
      return {
        label: `${unresolved.address} declares for_each`,
        value:
          `for_each = ${unresolved.expression} (${where}). Which keys that produces is unknown until Terraform runs, so this one node stands for the ` +
          `whole set: expanding it here would invent identities nothing ever observed.`,
      };
    case 'module':
      return {
        label: `${unresolved.address} is not expanded`,
        value: `source = ${unresolved.expression} (${where}). The module's own resources live in another directory this import did not read.`,
      };
    case 'data':
      return {
        label: `${unresolved.address} is a query, not a resource`,
        value: `A data source describes something to look up at apply time (${where}); it was read for the references it declares and is not drawn.`,
      };
  }
};

/**
 * The unknowns of a source read, as blueprint assumptions.
 *
 * This is what makes the HCL path honest rather than lossy: everything the reader could
 * not resolve ends up written on the document, in the file's own words, attached to the
 * node it belongs to.
 */
export const hclAssumptions = (unresolved: readonly HclUnresolved[], idByAddress: ReadonlyMap<string, string>): readonly Assumption[] => {
  const shown = unresolved.slice(0, MAX_HCL_ASSUMPTIONS).map((entry) => {
    const { label, value } = sentence(entry);
    const resourceId = idByAddress.get(entry.address);
    return { id: `hcl:${entry.kind}:${entry.address}`, label, value, ...(resourceId === undefined ? {} : { resourceId }) };
  });
  const rest = unresolved.length - shown.length;
  return rest <= 0
    ? shown
    : [
        ...shown,
        {
          id: 'hcl:unresolved:more',
          label: `${String(rest)} more unresolved expressions`,
          value: `The source left ${String(unresolved.length)} things unresolved; the first ${String(MAX_HCL_ASSUMPTIONS)} are listed above.`,
        },
      ];
};

/** `tf:aws_vpc.main` → the engine id of that node, for the assumptions to point at. */
const idsByAddress = (read: HclRead): ReadonlyMap<string, string> =>
  new Map(read.resources.flatMap((resource) => (resource.nativeId.startsWith('tf:') ? [[resource.nativeId.slice(3), resource.id] as const] : [])));

/** One layout run at seed time and never again; `--grid` asks for the deterministic grid instead. */
const seedPositions = async (read: HclRead, grid: boolean, io: CliIo): Promise<PositionMap> => {
  if (grid) return {};
  const result = await layout({ resources: [...read.resources], relationships: [...read.relationships] });
  note(io, describeLayout(result.stats));
  return result.positions;
};

/** What `execute` hands over, after citty parsed it. */
export interface HclImportArgs {
  readonly dir?: string | undefined;
  /** The shared `--format`; anything but `json` is refused, because a document is not a drawing. */
  readonly format?: string | undefined;
  /** Flags of the snapshot targets the operator also passed, so they can be named in the refusal. */
  readonly strays?: readonly string[] | undefined;
  readonly blueprint?: boolean | undefined;
  readonly name?: string | undefined;
  readonly slug?: string | undefined;
  readonly ref?: string | undefined;
  readonly grid?: boolean | undefined;
  readonly out?: string | undefined;
  readonly allowUnverifiedTool?: boolean | undefined;
}

/**
 * Reads a Terraform module's source and writes a blueprint.
 *
 * The order of the guards is deliberate: the artefact question is settled BEFORE a
 * directory is read or a binary is executed, so an operator who typed the wrong thing
 * never causes a third-party process to run.
 */
export const runHclImport = async (args: HclImportArgs, io: CliIo): Promise<number> => {
  if (args.blueprint !== true) {
    throw new CliError(
      E_HCL_ARTEFACT,
      'import hcl writes a blueprint, so it requires --blueprint. Terraform SOURCE is not an observation: count, for_each, variables and modules are ' +
        'unresolved until Terraform runs, so the set of resources the files describe is unknown and no snapshot can honestly be built from them. ' +
        'For a snapshot, import what Terraform resolved: `cloudmap import tf --plan <terraform show -json planfile>` (recommended) or `--state <terraform.tfstate>`.',
    );
  }
  const strays = args.strays ?? [];
  if (strays.length > 0) {
    throw new CliError(
      E_HCL_INPUT,
      `${strays.join(', ')} belong(s) to a snapshot import target; import hcl reads --dir <directory holding .tf files>`,
    );
  }
  if (args.format !== undefined && args.format !== 'json') {
    throw new CliError(
      E_HCL_ARTEFACT,
      `import hcl writes a document, not a drawing: --format ${args.format} is not one of its outputs. ` +
        'Draw it afterwards with `cloudmap blueprint render design.json --format svg -o design.svg`, which reads the boxes the seed stored.',
    );
  }
  const name = args.name ?? '';
  if (name.trim() === '') {
    throw new CliError(E_HCL_INPUT, 'pass --name "<what this design is>": a blueprint is an authored document and carries a name');
  }
  const directory = args.dir ?? '';
  if (directory === '') throw new CliError(E_HCL_INPUT, 'pass --dir <directory holding .tf files>');

  const pin = readToolPin(HCL_TOOL);
  const tool = await resolveTool({ pin, allowUnverified: args.allowUnverifiedTool === true });
  if (!tool.verified) note(io, `running an unverified ${HCL_TOOL} (${tool.reason ?? 'unverified'}); accepted with ${ALLOW_UNVERIFIED_FLAG}`);

  const paths = await readTerraformDirectory(directory);
  const files: readonly HclFile[] = await Promise.all(
    paths.map(async (path) => ({ path: basename(path), document: await runHcl2json(tool.path, path) })),
  );
  const read = await importHcl(files);

  const positions = await seedPositions(read, args.grid === true, io);
  const version = pin.version === '' ? 'unpinned' : pin.version;
  const document = await seedBlueprint({
    from: 'hcl',
    name,
    ...(args.slug === undefined ? {} : { slug: args.slug }),
    source: { resources: read.resources, relationships: read.relationships },
    positions,
    ref: args.ref ?? `${String(paths.length)} .tf file(s) via ${HCL_TOOL} ${version} (${tool.verified ? 'verified' : 'unverified'})`,
    assumptions: hclAssumptions(read.unresolved, idsByAddress(read)),
  });

  await writeText(args.out, `${JSON.stringify(document, null, 2)}\n`, io);
  note(io, `${document.name} (${document.slug}): ${String(document.resources.length)} resources, ${String(document.relationships.length)} relationships`);
  if (read.redactions.length > 0) note(io, `scrub removed ${String(read.redactions.length)} field(s) before writing`);
  if (read.unresolved.length > 0) {
    note(io, `${String(read.unresolved.length)} unresolved expression(s) recorded as assumptions; no count or for_each was expanded`);
  }
  note(io, 'raw HCL is the least reliable of the three Terraform artefacts: `terraform show -json <planfile>` is resolved and is the recommended source');
  return EXIT_OK;
};
