// SPDX-License-Identifier: MIT

/** Options accepted by {@link CloudmapError}. */
export interface CloudmapErrorOptions {
  /** The underlying error, when this one wraps another failure. */
  readonly cause?: unknown;
}

/**
 * Base class of every error thrown by the cloudmap packages.
 *
 * Errors are identified by a stable, machine-readable `code` (upper snake case,
 * `E_` prefix) so callers branch on the code, never on the message text.
 */
export class CloudmapError extends Error {
  override readonly name: string = 'CloudmapError';

  /** Stable machine-readable identifier of the failure. */
  readonly code: string;

  constructor(code: string, message: string, options?: CloudmapErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
  }
}

/** Type guard: `true` when `value` is a {@link CloudmapError} instance. */
export const isCloudmapError = (value: unknown): value is CloudmapError =>
  value instanceof CloudmapError;
