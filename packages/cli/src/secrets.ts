// SPDX-License-Identifier: MIT

/**
 * The process-wide secret register, and the sink that honours it.
 *
 * `agent` and `discover` already wrapped their own output in `redacted()`, but
 * that wrapper only ever protected the notes those commands wrote themselves.
 * A fatal failure is deliberately re-thrown out of `execute()` and printed by
 * the dispatcher through the sink the *caller* passed, and the text it prints
 * embeds the ingest server's own `error.message` verbatim — so an endpoint that
 * reflects the `Authorization` header it was presented with could make the CLI
 * print the bearer token on its way out.
 *
 * The fix is structural rather than per-command: every credential resolver
 * registers what it resolved the moment it holds it, and the dispatcher wraps
 * the sink once, for every command and for its own catch. Redaction stops being
 * a habit each command has to remember and becomes a property of the process.
 */
import { redact } from './agent/redact.js';
import type { CliIo } from './io.js';

const registered = new Set<string>();

/**
 * Records a value that must never appear on any stream this process writes.
 * Empty values are ignored; short ones are filtered later by {@link redact}.
 *
 * @param value - the secret, exactly as it will appear in text.
 */
export const registerSecret = (value: string): void => {
  if (value !== '') registered.add(value);
};

/** The secrets registered so far, for a caller that builds its own sink. */
export const knownSecrets = (): readonly string[] => [...registered];

/** Empties the register. Exists for tests; a real run never needs it. */
export const forgetSecrets = (): void => {
  registered.clear();
};

/**
 * Wraps a sink so every write is filtered through the register **as it stands
 * at write time** — a secret resolved after the wrapping is still masked.
 *
 * @param io - the sink to wrap.
 * @returns a sink writing the same text with every registered secret replaced.
 */
export const guardedIo = (io: CliIo): CliIo => ({
  write: (text: string) => {
    io.write(redact(text, [...registered]));
  },
  writeErr: (text: string) => {
    io.writeErr(redact(text, [...registered]));
  },
});
