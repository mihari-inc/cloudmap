// SPDX-License-Identifier: MIT

/**
 * File helpers shared by the commands: reading a JSON document with a useful
 * error, and writing a produced document either to a file or to stdout.
 */
import { readFile, writeFile } from 'node:fs/promises';

import { CliError, E_JSON_INVALID, describeError } from './errors.js';
import type { CliIo } from './io.js';
import { EXIT_VALIDATION } from './usage.js';

/**
 * Reads and parses a JSON file.
 *
 * @throws the underlying I/O error (missing file, permission) unchanged, and a
 * {@link CliError} `E_JSON_INVALID` when the bytes are not JSON.
 */
export const readJsonFile = async (path: string): Promise<unknown> => {
  const text = await readFile(path, 'utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new CliError(E_JSON_INVALID, `${path} is not valid JSON: ${describeError(cause)}`, EXIT_VALIDATION);
  }
};

/** Writes a text document to `out`, or to stdout when `out` is undefined. */
export const writeText = async (out: string | undefined, text: string, io: CliIo): Promise<void> => {
  if (out === undefined) {
    io.write(text.endsWith('\n') ? text : `${text}\n`);
    return;
  }
  await writeFile(out, text, 'utf8');
};

/** Writes bytes to `out`; binary documents are never piped to stdout. */
export const writeBytes = async (out: string, bytes: Uint8Array): Promise<void> => {
  await writeFile(out, bytes);
};
