// SPDX-License-Identifier: MIT

/**
 * The last line of defence for the two secrets an agent holds.
 *
 * The ingest token and the signing seed are never *meant* to be printed, but an
 * agent runs unattended for weeks and prints exception messages, server bodies
 * and configuration echoes; one of them one day contains a value it should not.
 * Wrapping the output sink costs nothing and turns "never write the secret" from
 * a review habit into a property of the process.
 */
import type { CliIo } from '../io.js';

/** What replaces a secret in any text the agent writes. */
export const REDACTION = '[redacted]';

/**
 * Values shorter than this are not masked: a short secret would blank out
 * ordinary words and make the output unreadable without protecting anything
 * (nothing this project generates is that short).
 */
export const MIN_REDACTED_LENGTH = 8;

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces every occurrence of every secret in `text`. */
export const redact = (text: string, secrets: readonly string[]): string =>
  secrets
    .filter((secret) => secret.length >= MIN_REDACTED_LENGTH)
    .reduce((current, secret) => current.replaceAll(new RegExp(escape(secret), 'g'), REDACTION), text);

/**
 * Wraps an output sink so no secret can leave through it.
 *
 * @param io - the sink to wrap.
 * @param secrets - the values that must never appear; empty and short ones are ignored.
 * @returns a sink writing the same text with every secret replaced.
 */
export const redacted = (io: CliIo, secrets: readonly string[]): CliIo => {
  const values = secrets.filter((secret) => secret !== '');
  if (values.length === 0) return io;
  return {
    write: (text: string) => {
      io.write(redact(text, values));
    },
    writeErr: (text: string) => {
      io.writeErr(redact(text, values));
    },
  };
};
