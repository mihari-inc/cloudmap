// SPDX-License-Identifier: MIT

/**
 * `cloudmap diff a.json b.json` — set arithmetic on two snapshots plus a
 * per-resource delta, printed as plain text (a terminal), as markdown (a review
 * comment) or as the `SnapshotDiff` document itself.
 *
 * Every rendering is deterministic: the lists are already sorted by the engine
 * and nothing timestamped is printed, so two runs on the same pair are
 * byte-equal.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { diffSnapshots, validateSnapshot } from '@mihari/cloudmap';
import type { SnapshotDiff } from '@mihari/cloudmap';

import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import { readJsonFile, writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { EXIT_OK } from '../usage.js';

/** `--format` was not one of the documented values. */
export const E_DIFF_FORMAT = 'E_DIFF_FORMAT';

/** Output formats of `diff`. */
export const DIFF_FORMATS: readonly string[] = Object.freeze(['text', 'md', 'json']);

/** Fields listed per changed resource before the rest is counted. */
export const MAX_LISTED_FIELDS = 8;

const meta = { name: 'diff', description: 'Compare two snapshots (text, markdown or JSON)' };

const args = {
  before: { type: 'positional', description: 'Older snapshot', valueHint: 'a.json' },
  after: { type: 'positional', description: 'Newer snapshot', valueHint: 'b.json' },
  format: { type: 'string', description: `Output format (${DIFF_FORMATS.join('|')})`, default: 'md' },
  out: { type: 'string', alias: 'o', description: 'Write the diff here instead of stdout' },
} satisfies ArgsDef;

/** Top-level field names a jsondiffpatch delta touched, sorted. */
export const changedFields = (delta: unknown): readonly string[] =>
  typeof delta === 'object' && delta !== null
    ? Object.keys(delta as Record<string, unknown>)
        .filter((key) => key !== '_t')
        .sort()
    : [];

const fieldList = (delta: unknown): string => {
  const fields = changedFields(delta);
  const shown = fields.slice(0, MAX_LISTED_FIELDS).join(', ');
  const rest = fields.length - MAX_LISTED_FIELDS;
  const suffix = rest > 0 ? `, +${String(rest)} more` : '';
  return fields.length === 0 ? 'no field' : `${String(fields.length)} field(s): ${shown}${suffix}`;
};

const section = (title: string, items: readonly string[]): readonly string[] =>
  items.length === 0 ? [] : ['', `## ${title} (${String(items.length)})`, '', ...items.map((item) => `- ${item}`)];

/** Renders a diff as markdown. Pure: same input, same bytes. */
export const renderMarkdown = (diff: SnapshotDiff): string => {
  const empty =
    diff.added.length === 0 &&
    diff.removed.length === 0 &&
    diff.changed.length === 0 &&
    diff.relAdded.length === 0 &&
    diff.relRemoved.length === 0;

  const head = [
    '# Snapshot diff',
    '',
    `- from: \`${diff.from}\``,
    `- to: \`${diff.to}\``,
    `- resources: +${String(diff.added.length)} / -${String(diff.removed.length)} / ~${String(diff.changed.length)}`,
    `- relationships: +${String(diff.relAdded.length)} / -${String(diff.relRemoved.length)}`,
  ];

  const body = empty
    ? ['', 'No differences.']
    : [
        ...section('Added resources', diff.added.map((id) => `\`${id}\``)),
        ...section('Removed resources', diff.removed.map((id) => `\`${id}\``)),
        ...section(
          'Changed resources',
          diff.changed.map((entry) => `\`${entry.id}\` — ${fieldList(entry.delta)}`),
        ),
        ...section('Added relationships', diff.relAdded.map((key) => `\`${key}\``)),
        ...section('Removed relationships', diff.relRemoved.map((key) => `\`${key}\``)),
      ];

  return `${[...head, ...body].join('\n')}\n`;
};

const textSection = (title: string, items: readonly string[]): readonly string[] =>
  items.length === 0 ? [] : ['', `${title} (${String(items.length)}):`, ...items.map((item) => `  ${item}`)];

/** Renders a diff as plain text — the same content as the markdown, without the markup. */
export const renderText = (diff: SnapshotDiff): string => {
  const head = [
    `from ${diff.from}`,
    `to   ${diff.to}`,
    `resources     +${String(diff.added.length)} / -${String(diff.removed.length)} / ~${String(diff.changed.length)}`,
    `relationships +${String(diff.relAdded.length)} / -${String(diff.relRemoved.length)}`,
  ];
  const body = [
    ...textSection('Added resources', diff.added),
    ...textSection('Removed resources', diff.removed),
    ...textSection(
      'Changed resources',
      diff.changed.map((entry) => `${entry.id} — ${fieldList(entry.delta)}`),
    ),
    ...textSection('Added relationships', diff.relAdded),
    ...textSection('Removed relationships', diff.relRemoved),
  ];
  return `${[...head, ...(body.length === 0 ? ['', 'No differences.'] : body)].join('\n')}\n`;
};

/** The renderer of each non-JSON format. */
const RENDERERS: Readonly<Record<string, (diff: SnapshotDiff) => string>> = Object.freeze({
  text: renderText,
  md: renderMarkdown,
});

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const format = parsed.format ?? 'md';
  if (!DIFF_FORMATS.includes(format)) {
    throw new CliError(E_DIFF_FORMAT, `unknown --format "${format}"; use ${DIFF_FORMATS.join(' or ')}`);
  }

  const [before, after] = await Promise.all([
    readJsonFile(parsed.before ?? ''),
    readJsonFile(parsed.after ?? ''),
  ]);
  const diff = diffSnapshots(validateSnapshot(before), validateSnapshot(after));

  const text = format === 'json' ? `${JSON.stringify(diff, null, 2)}\n` : (RENDERERS[format] ?? renderMarkdown)(diff);
  await writeText(parsed.out, text, io);
  return EXIT_OK;
};

/** The `diff` command. */
export const command: CliCommand = { meta, args, execute };
