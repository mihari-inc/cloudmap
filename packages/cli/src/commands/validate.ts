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
import { noteIssues } from '../issues.js';
import { line, note } from '../io.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

const meta = { name: 'validate', description: `Check a file against the ${SNAPSHOT_SCHEMA} schema` };

const args = {
  file: { type: 'positional', description: 'Snapshot file to validate', valueHint: 'graph.json' },
} satisfies ArgsDef;

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const result = safeValidateSnapshot(await readJsonFile(parsed.file ?? ''));

  if (!result.ok) {
    noteIssues(io, 'schema violation(s)', parsed.file ?? '', result.issues);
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
