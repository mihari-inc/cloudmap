// SPDX-License-Identifier: MIT

/**
 * `cloudmap blueprint <new|seed|validate|render|diff>` — the blank canvas, from the
 * command line.
 *
 * The editor that draws these documents is the paid part of the product. That is a
 * commercial choice and not this package's business; what WOULD be this package's
 * business is a format nobody can use without an account. So every operation the canvas
 * performs on a `cloudmap.blueprint/v1` document — create it, seed it from what you
 * already have, check it, draw it, compare two revisions of it — is here, in the
 * open-source CLI, with no credential, no network call and no server anywhere in it.
 *
 * SEEDING IS A ONE-WAY DOOR (ADR-15). `seed` reads an observation and writes an authored
 * document; nothing here goes back the other way, `seededFrom` is free text rather than
 * a link, and a document whose source has since changed is not stale — it is a design.
 *
 * ELK RUNS ONCE, AT SEED TIME. Blueprint geometry is total, so `validate`, `render` and
 * `diff` never lay anything out: they read the boxes the author placed. `--grid` skips
 * even the seed-time pass and stores the deterministic grid instead.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Relationship, Resource } from '@mihari/cloudmap';
import {
  BLUEPRINT_SCHEMA,
  MAX_BLUEPRINT_RESOURCES,
  safeValidateBlueprint,
  seedBlueprint,
  validateBlueprint,
  verifyBlueprintId,
} from '@mihari/cloudmap/blueprint';
import type { Blueprint, Box, SeedKind } from '@mihari/cloudmap/blueprint';
import { importTfShowPlan, importTfstateV4 } from '@mihari/cloudmap/iac';
import { layout } from '@mihari/cloudmap/layout';
import type { PositionMap } from '@mihari/cloudmap/layout';
import { EXPORT_FORMATS } from '@mihari/cloudmap/render';

import { blueprintScene } from '../blueprint-scene.js';
import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import { assertExportable, writeScene } from '../export.js';
import { readJsonFile, writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { describeLayout } from '../scene.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

/** No subcommand, or one this build does not have. */
export const E_BLUEPRINT_SUBCOMMAND = 'E_BLUEPRINT_SUBCOMMAND';
/** A document was asked for without the name it must carry. */
export const E_BLUEPRINT_NAME = 'E_BLUEPRINT_NAME';
/** `--from` names no source this build can seed from. */
export const E_BLUEPRINT_SEED_FROM = 'E_BLUEPRINT_SEED_FROM';
/** A seed was asked for with no document to read. */
export const E_BLUEPRINT_SEED_INPUT = 'E_BLUEPRINT_SEED_INPUT';
/** The file is not a `cloudmap.blueprint/v1` document. */
export const E_BLUEPRINT_INPUT = 'E_BLUEPRINT_INPUT';
/** `--format` is not one of the documented values. */
export const E_BLUEPRINT_FORMAT = 'E_BLUEPRINT_FORMAT';

/** The verbs of this command, in the order the help lists them. */
export const BLUEPRINT_SUBCOMMANDS: readonly string[] = Object.freeze(['new', 'seed', 'validate', 'render', 'diff']);

/** Sources a document can be seeded FROM. `blank` is `blueprint new`, and is refused here on purpose. */
export const SEED_SOURCES: readonly string[] = Object.freeze(['snapshot', 'tfstate', 'tf-plan', 'hcl']);

/** Output formats of `blueprint diff`, the same three `cloudmap diff` writes. */
export const BLUEPRINT_DIFF_FORMATS: readonly string[] = Object.freeze(['text', 'md', 'json']);

/** Issues printed before the count is summarised, as `validate` does for a snapshot. */
export const MAX_PRINTED_ISSUES = 20;

const meta = { name: 'blueprint', description: 'Create, check, draw and compare a cloudmap.blueprint/v1 document' };

const args = {
  // Optional to the parser, required by `execute`: citty's own "missing positional"
  // message would name the argument without ever naming the verbs it accepts.
  subcommand: { type: 'positional', required: false, description: `What to do (${BLUEPRINT_SUBCOMMANDS.join('|')})`, valueHint: BLUEPRINT_SUBCOMMANDS.join('|') },
  file: { type: 'positional', required: false, description: 'Document to read (validate, render, diff)', valueHint: 'canvas.json' },
  other: { type: 'positional', required: false, description: 'Second document, for diff', valueHint: 'after.json' },
  name: { type: 'string', description: 'Document name (new, seed)' },
  slug: { type: 'string', description: 'Document slug; derived from the name when absent' },
  from: { type: 'string', description: `What to seed from (${SEED_SOURCES.join('|')})` },
  in: { type: 'string', description: 'Document the seed reads' },
  ref: { type: 'string', description: 'Free text recorded as the provenance of the seed' },
  grid: { type: 'boolean', default: false, description: 'Skip the seed-time layout pass and store the deterministic grid' },
  theme: { type: 'string', description: 'Canvas theme (dark|light)' },
  format: { type: 'string', description: `render: ${EXPORT_FORMATS.join('|')}; diff: ${BLUEPRINT_DIFF_FORMATS.join('|')}` },
  out: { type: 'string', alias: 'o', description: 'Write the document here instead of stdout' },
} satisfies ArgsDef;

type Parsed = ReturnType<typeof parseArgs<typeof args>>;

const requireName = (name: string | undefined): string => {
  if (name === undefined || name.trim() === '') {
    throw new CliError(E_BLUEPRINT_NAME, 'pass --name "<what this design is>": a document a human authored carries a name');
  }
  return name;
};

const themeOf = (value: string | undefined): { readonly theme?: 'dark' | 'light' } => {
  if (value === undefined) return {};
  if (value !== 'dark' && value !== 'light') throw new CliError(E_BLUEPRINT_FORMAT, `unknown --theme "${value}"; use dark or light`);
  return { theme: value };
};

/** Reads a document and refuses anything that is not an authored one, with the validation exit code. */
const readBlueprint = async (path: string): Promise<Blueprint> => {
  const document = await readJsonFile(path);
  const schema = typeof document === 'object' && document !== null ? (document as { schema?: unknown }).schema : undefined;
  if (schema !== BLUEPRINT_SCHEMA) {
    throw new CliError(
      E_BLUEPRINT_INPUT,
      `${path} is not a ${BLUEPRINT_SCHEMA} document (schema: ${typeof schema === 'string' ? schema : 'absent'}); "cloudmap render" and "cloudmap diff" read observations`,
      EXIT_VALIDATION,
    );
  }
  return validateBlueprint(document);
};

/** The rows a seed carries, whatever document produced them. */
interface SeedRows {
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
  readonly ref?: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * Rows a host's own reader produced, as `{ resources, relationships }`.
 *
 * The engine ships NO HCL PARSER of its own, deliberately (it reads JSON only), so
 * `--from hcl` takes the rows rather than pretending to parse the language, and records
 * honestly that the author started from HCL. To have the CLI do the conversion for you,
 * use `cloudmap import hcl --dir <dir> --blueprint`, which runs the optional
 * out-of-process `hcl2json` and seeds the same document.
 */
const readRows = async (path: string): Promise<SeedRows> => {
  const document = await readJsonFile(path);
  if (!isRecord(document) || !Array.isArray(document.resources)) {
    throw new CliError(
      E_BLUEPRINT_SEED_INPUT,
      `${path} carries no rows: --from hcl reads {"resources": [...], "relationships": [...]} produced by your own HCL reader. ` +
        `To read .tf files here instead, run "cloudmap import hcl --dir <directory> --blueprint --name <name>", which converts them with the optional hcl2json binary`,
      EXIT_VALIDATION,
    );
  }
  return {
    resources: document.resources as readonly Resource[],
    relationships: (Array.isArray(document.relationships) ? document.relationships : []) as readonly Relationship[],
  };
};

const rowsOfSnapshot = async (path: string): Promise<SeedRows> => {
  const snapshot = validateSnapshot(await readJsonFile(path));
  return { resources: snapshot.resources, relationships: snapshot.relationships, ref: snapshot.id };
};

const rowsOfTerraform = async (path: string, plan: boolean): Promise<SeedRows> => {
  const result = await (plan ? importTfShowPlan : importTfstateV4)(await readJsonFile(path));
  const snapshot = validateSnapshot(result.snapshot);
  return { resources: snapshot.resources, relationships: snapshot.relationships, ref: snapshot.ref ?? snapshot.id };
};

const rowsFor = async (from: string, path: string): Promise<SeedRows> => {
  if (from === 'snapshot') return await rowsOfSnapshot(path);
  if (from === 'tfstate') return await rowsOfTerraform(path, false);
  if (from === 'tf-plan') return await rowsOfTerraform(path, true);
  return await readRows(path);
};

/** One layout run, at seed time and never again; `--grid` asks for the deterministic grid instead. */
const seedPositions = async (rows: SeedRows, grid: boolean, io: CliIo): Promise<PositionMap> => {
  if (grid) return {};
  const result = await layout({ resources: [...rows.resources], relationships: [...rows.relationships] });
  note(io, describeLayout(result.stats));
  return result.positions;
};

/** `11 resources, 8 relationships, 0 annotations` — what a document holds, for stderr and the ok line. */
const contentsOf = (doc: Blueprint): string =>
  `${String(doc.resources.length)} resources, ${String(doc.relationships.length)} relationships, ${String(doc.annotations.length)} annotations`;

const emitDocument = async (doc: Blueprint, out: string | undefined, io: CliIo): Promise<void> => {
  await writeText(out, `${JSON.stringify(doc, null, 2)}\n`, io);
  note(io, `${doc.name} (${doc.slug}), version ${String(doc.version)}: ${contentsOf(doc)}`);
};

const runNew = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const doc = await seedBlueprint({
    from: 'blank',
    name: requireName(parsed.name),
    ...(parsed.slug === undefined ? {} : { slug: parsed.slug }),
    ...themeOf(parsed.theme),
  });
  await emitDocument(doc, parsed.out, io);
  return EXIT_OK;
};

const runSeed = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const from = parsed.from ?? '';
  if (from === 'blank') {
    throw new CliError(E_BLUEPRINT_SEED_FROM, 'a blank document is seeded from nothing: use "cloudmap blueprint new --name <name>"');
  }
  if (!SEED_SOURCES.includes(from)) {
    throw new CliError(E_BLUEPRINT_SEED_FROM, `unknown --from "${from}"; this build seeds from ${SEED_SOURCES.join(', ')}`);
  }
  const input = parsed.in;
  if (input === undefined || input === '') {
    throw new CliError(E_BLUEPRINT_SEED_INPUT, `pass --in <file>: seeding from ${from} reads a document`);
  }
  const name = requireName(parsed.name);

  const rows = await rowsFor(from, input);
  const positions = await seedPositions(rows, parsed.grid === true, io);
  const ref = parsed.ref ?? rows.ref;
  const doc = await seedBlueprint({
    from: from as SeedKind,
    name,
    ...(parsed.slug === undefined ? {} : { slug: parsed.slug }),
    source: { resources: rows.resources, relationships: rows.relationships },
    positions,
    ...(ref === undefined ? {} : { ref }),
    ...themeOf(parsed.theme),
  });
  await emitDocument(doc, parsed.out, io);
  note(io, `seeded from ${from}; the door is one-way — nothing here reads ${input} again`);
  return EXIT_OK;
};

/**
 * The cap, checked before the schema is.
 *
 * Past {@link MAX_BLUEPRINT_RESOURCES} boxes the artefact is not an authored design but
 * an undiscovered estate, and reporting that one fact is far more useful than the two
 * thousand schema issues a document that size produces.
 */
export const cappedResourceCount = (document: unknown): number | undefined => {
  if (!isRecord(document) || !Array.isArray(document.resources)) return undefined;
  return document.resources.length > MAX_BLUEPRINT_RESOURCES ? document.resources.length : undefined;
};

const runValidate = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const path = parsed.file ?? '';
  const document = await readJsonFile(path);

  const oversized = cappedResourceCount(document);
  if (oversized !== undefined) {
    note(io, `${path} holds ${String(oversized)} resources; a ${BLUEPRINT_SCHEMA} document is capped at ${String(MAX_BLUEPRINT_RESOURCES)}.`);
    note(io, 'A drawing that large is an undiscovered estate, not a design: run "cloudmap discover", then annotate the observation with "cloudmap manual".');
    return EXIT_VALIDATION;
  }

  const result = safeValidateBlueprint(document);
  if (!result.ok) {
    note(io, `${String(result.issues.length)} violation(s) in ${path}:`);
    for (const issue of result.issues.slice(0, MAX_PRINTED_ISSUES)) {
      note(io, `  ${issue.path === '' ? '<root>' : issue.path}: ${issue.message}`);
    }
    if (result.issues.length > MAX_PRINTED_ISSUES) note(io, `  (+${String(result.issues.length - MAX_PRINTED_ISSUES)} more)`);
    return EXIT_VALIDATION;
  }

  const { blueprint } = result;
  line(io, `ok ${BLUEPRINT_SCHEMA}: ${contentsOf(blueprint)}, version ${String(blueprint.version)}`);
  if (!(await verifyBlueprintId(blueprint))) {
    note(io, 'warning: id is not the hash of the content — this is a draft, not a saved revision');
  }
  return EXIT_OK;
};

const runRender = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const format = parsed.format ?? 'svg';
  assertExportable(format, parsed.out);

  const doc = await readBlueprint(parsed.file ?? '');
  if (doc.annotations.length > 0) {
    note(io, `${String(doc.annotations.length)} annotation(s) are not drawn: a scene carries resources and edges, and a note, a frame or an arrow is neither`);
  }
  await writeScene(format, blueprintScene(doc), parsed.out, undefined, io, { blueprint: true, title: doc.name });
  return EXIT_OK;
};

/** One resource whose fields differ between two revisions. */
export interface ChangedResource {
  readonly id: string;
  readonly fields: readonly string[];
}

/** What changed between two revisions of an authored document. */
export interface BlueprintDiff {
  readonly from: string;
  readonly to: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly ChangedResource[];
  readonly moved: readonly string[];
  readonly resized: readonly string[];
  readonly edgesAdded: readonly string[];
  readonly edgesRemoved: readonly string[];
  readonly annotationsAdded: readonly string[];
  readonly annotationsRemoved: readonly string[];
  readonly annotationsChanged: readonly string[];
}

const sorted = (values: Iterable<string>): readonly string[] => [...values].sort();

const changedFieldsOf = (before: Resource, after: Resource): readonly string[] =>
  sorted(
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (key) => JSON.stringify((before as Record<string, unknown>)[key]) !== JSON.stringify((after as Record<string, unknown>)[key]),
    ),
  );

const sameBox = (a: Box | undefined, b: Box | undefined, axes: readonly (keyof Box)[]): boolean =>
  a !== undefined && b !== undefined && axes.every((axis) => a[axis] === b[axis]);

/**
 * Set arithmetic over two revisions of one design. Pure and deterministic: every list
 * is sorted by id, so two runs on the same pair write the same bytes.
 */
export const diffBlueprints = (before: Blueprint, after: Blueprint): BlueprintDiff => {
  const was = new Map(before.resources.map((resource) => [resource.id, resource]));
  const is = new Map(after.resources.map((resource) => [resource.id, resource]));
  const kept = [...is.keys()].filter((id) => was.has(id)).sort();

  const wasAnnotation = new Map(before.annotations.map((annotation) => [annotation.id, annotation]));
  const isAnnotation = new Map(after.annotations.map((annotation) => [annotation.id, annotation]));

  return {
    from: before.id,
    to: after.id,
    fromVersion: before.version,
    toVersion: after.version,
    added: sorted([...is.keys()].filter((id) => !was.has(id))),
    removed: sorted([...was.keys()].filter((id) => !is.has(id))),
    changed: kept
      .map((id) => ({ id, fields: changedFieldsOf(was.get(id) as Resource, is.get(id) as Resource) }))
      .filter((entry) => entry.fields.length > 0),
    moved: kept.filter((id) => !sameBox(before.geometry[id], after.geometry[id], ['x', 'y'])),
    resized: kept.filter((id) => !sameBox(before.geometry[id], after.geometry[id], ['w', 'h'])),
    edgesAdded: sorted(after.relationships.map((r) => r.key).filter((key) => !before.relationships.some((r) => r.key === key))),
    edgesRemoved: sorted(before.relationships.map((r) => r.key).filter((key) => !after.relationships.some((r) => r.key === key))),
    annotationsAdded: sorted([...isAnnotation.keys()].filter((id) => !wasAnnotation.has(id))),
    annotationsRemoved: sorted([...wasAnnotation.keys()].filter((id) => !isAnnotation.has(id))),
    annotationsChanged: sorted(
      [...isAnnotation.keys()].filter(
        (id) => wasAnnotation.has(id) && JSON.stringify(wasAnnotation.get(id)) !== JSON.stringify(isAnnotation.get(id)),
      ),
    ),
  };
};

const boxText = (box: Box | undefined): string =>
  box === undefined ? 'nowhere' : `(${String(box.x)},${String(box.y)} ${String(box.w)}x${String(box.h)})`;

const section = (title: string, items: readonly string[], bullet: string): readonly string[] =>
  items.length === 0 ? [] : ['', `${title} (${String(items.length)}):`, ...items.map((item) => `${bullet}${item}`)];

const moveLines = (diff: BlueprintDiff, before: Blueprint, after: Blueprint): readonly string[] =>
  diff.moved.map((id) => `${id} moved ${boxText(before.geometry[id])} -> ${boxText(after.geometry[id])}`);

const resizeLines = (diff: BlueprintDiff, before: Blueprint, after: Blueprint): readonly string[] =>
  diff.resized.map((id) => `${id} resized ${boxText(before.geometry[id])} -> ${boxText(after.geometry[id])}`);

const headLines = (diff: BlueprintDiff, before: Blueprint, after: Blueprint): readonly string[] => [
  `from ${diff.from} v${String(diff.fromVersion)} "${before.name}"`,
  `to   ${diff.to} v${String(diff.toVersion)} "${after.name}"`,
  `resources   +${String(diff.added.length)} / -${String(diff.removed.length)} / ~${String(diff.changed.length)}`,
  `geometry    ${String(diff.moved.length)} moved, ${String(diff.resized.length)} resized`,
  `edges       +${String(diff.edgesAdded.length)} / -${String(diff.edgesRemoved.length)}`,
  `annotations +${String(diff.annotationsAdded.length)} / -${String(diff.annotationsRemoved.length)} / ~${String(diff.annotationsChanged.length)}`,
];

const bodyLines = (diff: BlueprintDiff, before: Blueprint, after: Blueprint, bullet: string): readonly string[] => [
  ...section('Added resources', diff.added, bullet),
  ...section('Removed resources', diff.removed, bullet),
  ...section('Changed resources', diff.changed.map((entry) => `${entry.id} — ${String(entry.fields.length)} field(s): ${entry.fields.join(', ')}`), bullet),
  ...section('Moved boxes', moveLines(diff, before, after), bullet),
  ...section('Resized boxes', resizeLines(diff, before, after), bullet),
  ...section('Added edges', diff.edgesAdded, bullet),
  ...section('Removed edges', diff.edgesRemoved, bullet),
  ...section('Added annotations', diff.annotationsAdded, bullet),
  ...section('Removed annotations', diff.annotationsRemoved, bullet),
  ...section('Changed annotations', diff.annotationsChanged, bullet),
];

/** Plain text for a terminal. */
export const renderDiffText = (diff: BlueprintDiff, before: Blueprint, after: Blueprint): string => {
  const body = bodyLines(diff, before, after, '  ');
  return `${[...headLines(diff, before, after), ...(body.length === 0 ? ['', 'No differences.'] : body)].join('\n')}\n`;
};

/** Markdown for a review comment. */
export const renderDiffMarkdown = (diff: BlueprintDiff, before: Blueprint, after: Blueprint): string => {
  const body = bodyLines(diff, before, after, '- ').map((entry) => (entry.endsWith('):') ? `## ${entry.slice(0, -1)}` : entry));
  return `${['# Blueprint diff', '', ...headLines(diff, before, after).map((entry) => `- ${entry}`), ...(body.length === 0 ? ['', 'No differences.'] : body)].join('\n')}\n`;
};

const runDiff = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const format = parsed.format ?? 'text';
  if (!BLUEPRINT_DIFF_FORMATS.includes(format)) {
    throw new CliError(E_BLUEPRINT_FORMAT, `unknown --format "${format}"; use ${BLUEPRINT_DIFF_FORMATS.join(', ')}`);
  }
  const [before, after] = await Promise.all([readBlueprint(parsed.file ?? ''), readBlueprint(parsed.other ?? '')]);
  const diff = diffBlueprints(before, after);
  const text =
    format === 'json'
      ? `${JSON.stringify(diff, null, 2)}\n`
      : format === 'md'
        ? renderDiffMarkdown(diff, before, after)
        : renderDiffText(diff, before, after);
  await writeText(parsed.out, text, io);
  return EXIT_OK;
};

const RUNNERS: Readonly<Record<string, (parsed: Parsed, io: CliIo) => Promise<number>>> = Object.freeze({
  new: runNew,
  seed: runSeed,
  validate: runValidate,
  render: runRender,
  diff: runDiff,
});

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const runner = RUNNERS[parsed.subcommand ?? ''];
  if (runner === undefined) {
    throw new CliError(
      E_BLUEPRINT_SUBCOMMAND,
      `unknown blueprint subcommand "${parsed.subcommand ?? ''}"; use ${BLUEPRINT_SUBCOMMANDS.join(', ')}`,
    );
  }
  return await runner(parsed, io);
};

/** The `blueprint` command. */
export const command: CliCommand = { meta, args, execute };
