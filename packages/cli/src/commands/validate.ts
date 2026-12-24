// SPDX-License-Identifier: MIT

/**
 * `cloudmap validate <file>` — checks a document against `cloudmap.snapshot/v1`,
 * the same zod schema the published JSON Schema is generated from. Exit 3 lists
 * the failing paths; exit 0 prints a one-line summary.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { SNAPSHOT_SCHEMA, safeValidateSnapshot, verifySnapshotId } from '@mihari/cloudmap';

import type { CliCommand } from '../command.js';
import { readJsonFile } from '../files.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

/** Issues printed before the count is summarised. */
export const MAX_PRINTED_ISSUES = 20;

const meta = { name: 'validate', description: `Check a file against the ${SNAPSHOT_SCHEMA} schema` };

const args = {
  file: { type: 'positional', description: 'Snapshot file to validate', valueHint: 'graph.json' },
} satisfies ArgsDef;

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const result = safeValidateSnapshot(await readJsonFile(parsed.file ?? ''));

  if (!result.ok) {
    note(io, `${String(result.issues.length)} schema violation(s) in ${parsed.file ?? ''}:`);
    for (const issue of result.issues.slice(0, MAX_PRINTED_ISSUES)) {
      note(io, `  ${issue.path === '' ? '<root>' : issue.path}: ${issue.message}`);
    }
    if (result.issues.length > MAX_PRINTED_ISSUES) {
      note(io, `  (+${String(result.issues.length - MAX_PRINTED_ISSUES)} more)`);
    }
    return EXIT_VALIDATION;
  }

  const { snapshot } = result;
  line(
    io,
    `ok ${SNAPSHOT_SCHEMA}: ${snapshot.resources.length} resources, ${snapshot.relationships.length} relationships, kind ${snapshot.kind}`,
  );
  if (!(await verifySnapshotId(snapshot))) {
    note(io, 'warning: id does not match the content hash of resources + relationships');
  }
  return EXIT_OK;
};

/** The `validate` command. */
export const command: CliCommand = { meta, args, execute };
