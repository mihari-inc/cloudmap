// SPDX-License-Identifier: MIT

/**
 * The shape every command module exports. `meta` and `args` are citty
 * definitions, used for `--help`; `execute` parses the raw arguments itself and
 * returns the exit code, so the dispatcher never guesses one.
 */
import type { ArgsDef, CommandMeta } from 'citty';

import type { CliIo } from './io.js';

/** One command of the CLI. */
export interface CliCommand {
  readonly meta: CommandMeta;
  readonly args: ArgsDef;
  readonly execute: (rawArgs: readonly string[], io: CliIo) => Promise<number>;
}
