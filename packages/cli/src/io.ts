// SPDX-License-Identifier: MIT

/**
 * Output sinks. Commands never touch `process.stdout` directly, so a test can
 * capture what a command writes without spawning it.
 */

/** Where a command writes. Both functions write verbatim: no newline is added. */
export interface CliIo {
  readonly write: (text: string) => void;
  readonly writeErr: (text: string) => void;
}

/** Writes `text` and a newline to stdout — the document a command produces. */
export const line = (io: CliIo, text = ''): void => {
  io.write(`${text}\n`);
};

/** Writes `text` and a newline to stderr — progress, warnings and summaries. */
export const note = (io: CliIo, text: string): void => {
  io.writeErr(`${text}\n`);
};

/** The real process streams. */
export const processIo: CliIo = Object.freeze({
  write: (text: string) => {
    process.stdout.write(text);
  },
  writeErr: (text: string) => {
    process.stderr.write(text);
  },
});
