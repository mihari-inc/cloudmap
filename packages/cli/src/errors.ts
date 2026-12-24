// SPDX-License-Identifier: MIT

/**
 * CLI-level errors and the mapping from an error to an exit code.
 *
 * Engine errors carry a `code` string (`CloudmapError`); this module reads that
 * code structurally so the dispatcher never has to import the engine.
 */
import { EXIT_AUTH, EXIT_ERROR, EXIT_REFUSED, EXIT_VALIDATION } from './usage.js';

/** A problem with what the user asked for, carrying the exit code to return. */
export class CliError extends Error {
  /** Stable machine-readable code, `E_`-prefixed like the engine's. */
  readonly code: string;
  /** Exit code the dispatcher returns for this error. */
  readonly exitCode: number;

  constructor(code: string, message: string, exitCode: number = EXIT_ERROR) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** The input, or the document produced from it, failed a schema. */
export const E_JSON_INVALID = 'E_JSON_INVALID';

/** Engine error codes that mean "the input does not validate" (exit 3). */
const VALIDATION_CODES: ReadonlySet<string> = new Set([
  E_JSON_INVALID,
  'E_SNAPSHOT_INVALID',
  'E_BLUEPRINT_INVALID',
  'E_ENVELOPE_INVALID',
  'E_CONTROL_MESSAGE_INVALID',
  'E_CONFIG_INVALID',
  'E_FILTER_SYNTAX',
  'E_TFSTATE_INVALID',
  'E_TFSTATE_VERSION_UNSUPPORTED',
  'E_TF_SHOW_INVALID',
  'E_TF_SHOW_VERSION_UNSUPPORTED',
  'E_IAC_FORMAT_UNKNOWN',
]);

/** The `code` property of an error-like value. */
export const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const { code } = error as { readonly code: unknown };
  return typeof code === 'string' ? code : undefined;
};

/** Human-readable one-liner for any thrown value. */
export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Exit code for a thrown value: a {@link CliError} decides for itself, an engine
 * validation code is 3, everything else is 1.
 */
export const exitCodeFor = (error: unknown): number => {
  if (error instanceof CliError) return error.exitCode;
  const code = errorCode(error);
  return code !== undefined && VALIDATION_CODES.has(code) ? EXIT_VALIDATION : EXIT_ERROR;
};

/** Convenience constructors for the two credential failures (exit 4) and a refusal (exit 5). */
export const authError = (code: string, message: string): CliError => new CliError(code, message, EXIT_AUTH);
export const refusedError = (code: string, message: string): CliError => new CliError(code, message, EXIT_REFUSED);
