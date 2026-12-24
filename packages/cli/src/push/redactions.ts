// SPDX-License-Identifier: MIT

/**
 * What an operator is told when a snapshot reached this process carrying a
 * secret.
 *
 * `scrub()` removing a field is good news and bad news at once: nothing leaks,
 * and something upstream — a hand-edited file, a bring-your-own collector, a
 * provider whose allowlist has drifted — is producing data it should not. The
 * warning names the offending resources so the leak is fixed at the source
 * rather than silently cleaned up on every cycle.
 */
import type { Redaction } from '@mihari/cloudmap';

import type { CliIo } from '../io.js';
import { note } from '../io.js';

/** Offending resource ids listed one by one before the rest is counted. */
export const MAX_LISTED_REDACTIONS = 10;

/**
 * Warns, loudly and by resource id, when a snapshot still carried secrets.
 *
 * @param redactions - what `scrub()` had to remove; nothing is printed when empty.
 * @param io - where the warning goes.
 * @param origin - the half-sentence naming what handed the snapshot over.
 */
export const reportRedactions = (redactions: readonly Redaction[], io: CliIo, origin: string): void => {
  if (redactions.length === 0) return;
  const ids = [...new Set(redactions.map((redaction) => redaction.resourceId ?? '(snapshot)'))].sort();
  note(io, `scrub: ${String(redactions.length)} field(s) redacted before signing — ${origin}`);
  for (const id of ids.slice(0, MAX_LISTED_REDACTIONS)) note(io, `  ${id}`);
  const rest = ids.length - MAX_LISTED_REDACTIONS;
  if (rest > 0) note(io, `  +${String(rest)} more resource(s)`);
};
