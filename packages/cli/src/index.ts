// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap-cli` — command dispatcher.
 *
 * Every command module is loaded with `await import()` only when it runs, so
 * `--help` never pays for elkjs, zod or the icon sheet, and a future optional
 * provider package can be missing without breaking the rest of the CLI.
 */
import { defineCommand, renderUsage } from 'citty';

import type { CliCommand } from './command.js';
import { describeError, exitCodeFor } from './errors.js';
import type { CliIo } from './io.js';
import { line, note, processIo } from './io.js';
import { guardedIo } from './secrets.js';
import { COMMAND_NAMES, EXIT_ERROR, EXIT_OK, HELP_FLAGS, USAGE, VERSION_FLAGS, isCommandName } from './usage.js';
import type { CommandName } from './usage.js';
import { cliVersion } from './version.js';

export type { CliCommand } from './command.js';
export type { CliIo } from './io.js';
export { forgetSecrets, knownSecrets, registerSecret } from './secrets.js';
/**
 * The enrolment exchange, exported because the deployable agents of `deploy/`
 * run it before the CLI does: a Lambda or a Fargate task holds the pair, spends
 * it once, and stores the token it gets back in its own Secrets Manager secret —
 * work that happens outside a command, around one.
 */
export { ENROLMENT_CODE_ENV, STACK_NONCE_ENV, exchangeEnrolmentCode } from './push/enrol.js';
export type { EnrolmentPair } from './push/enrol.js';
/**
 * The vendor icon sets and their attribution lines, exported because an About
 * panel has to name whose artwork it is displaying — and because the terms are
 * the vendor's, never ours to paraphrase. No artwork travels with them.
 */
export { ICON_SET_IDS, VENDOR_ICON_SETS, iconSet, isIconSetId, vendorIconAttributions } from './icons/sets.js';
export type { IconSetId, VendorIconAttribution, VendorIconSetSpec } from './icons/sets.js';
export {
  COMMAND_NAMES,
  EXIT_AUTH,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PARTIAL,
  EXIT_REFUSED,
  EXIT_VALIDATION,
  USAGE,
} from './usage.js';

/** Lazy loader per command; the module is imported only when the command runs. */
const LOADERS: Readonly<Record<CommandName, () => Promise<CliCommand>>> = Object.freeze({
  import: async () => (await import('./commands/import.js')).command,
  validate: async () => (await import('./commands/validate.js')).command,
  diff: async () => (await import('./commands/diff.js')).command,
  layout: async () => (await import('./commands/layout.js')).command,
  render: async () => (await import('./commands/render.js')).command,
  serve: async () => (await import('./commands/serve.js')).command,
  blueprint: async () => (await import('./commands/blueprint.js')).command,
  manual: async () => (await import('./commands/manual.js')).command,
  discover: async () => (await import('./commands/discover.js')).command,
  agent: async () => (await import('./commands/agent.js')).command,
  push: async () => (await import('./commands/push.js')).command,
  keygen: async () => (await import('./commands/keygen.js')).command,
  policy: async () => (await import('./commands/policy.js')).command,
  price: async () => (await import('./commands/price.js')).command,
  posture: async () => (await import('./commands/posture.js')).command,
  icons: async () => (await import('./commands/icons.js')).command,
  doctor: async () => (await import('./commands/doctor.js')).command,
});

const helpRequested = (argv: readonly string[]): boolean => argv.some((argument) => HELP_FLAGS.has(argument));

/**
 * Runs one invocation.
 *
 * @param argv - Arguments without the node and script entries.
 * @param rawIo - Where the command writes; wrapped so no registered secret
 *   can leave through it, whichever path produced the text.
 * @returns the exit code; the caller decides how to exit.
 */
export const run = async (argv: readonly string[], rawIo: CliIo): Promise<number> => {
  // Wrapped once, here: every command writes through it, and so does the catch
  // below, which prints server-supplied text on the one path — a fatal failure —
  // that leaves `execute()` without passing through a command's own wrapper.
  const io = guardedIo(rawIo);
  const [name, ...rest] = argv;
  if (name === undefined || HELP_FLAGS.has(name)) {
    line(io, USAGE);
    return EXIT_OK;
  }
  if (VERSION_FLAGS.has(name)) {
    line(io, cliVersion());
    return EXIT_OK;
  }
  if (!isCommandName(name)) {
    note(io, `cloudmap: unknown command "${name}"`);
    note(io, `Available commands: ${COMMAND_NAMES.join(', ')}`);
    return EXIT_ERROR;
  }

  try {
    const command = await LOADERS[name]();
    if (helpRequested(rest)) {
      line(io, await renderUsage(defineCommand({ meta: command.meta, args: command.args })));
      return EXIT_OK;
    }
    return await command.execute(rest, io);
  } catch (error) {
    note(io, `cloudmap ${name}: ${describeError(error)}`);
    return exitCodeFor(error);
  }
};

/** Entry point of `bin/cloudmap.mjs`: runs against the process streams. */
export const main = (argv: readonly string[]): Promise<number> => run(argv, processIo);
