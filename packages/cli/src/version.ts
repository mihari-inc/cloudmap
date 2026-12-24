// SPDX-License-Identifier: MIT

/**
 * Versions reported on the wire (`agent.version`, `agent.engineVersion`), and
 * the Node version `cloudmap doctor` says it needs.
 *
 * They are read from the package manifests at runtime, never inlined into the
 * user-facing text, so a released binary reports what it actually is.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const UNKNOWN = '0.0.0-unknown';
const require = createRequire(import.meta.url);

const versionOf = (json: string): string => {
  const parsed = JSON.parse(json) as { readonly version?: unknown };
  return typeof parsed.version === 'string' ? parsed.version : UNKNOWN;
};

const readOwnManifest = (): string => readFileSync(new URL('../package.json', import.meta.url), 'utf8');

/** Version of this CLI package. */
export const cliVersion = (): string => {
  try {
    return versionOf(readOwnManifest());
  } catch {
    return UNKNOWN;
  }
};

/** Node versions this CLI accepts, as its manifest states them. */
export const requiredNode = (): string =>
  (JSON.parse(readOwnManifest()) as { readonly engines: { readonly node: string } }).engines.node;

/** Version of the engine this CLI is built against. */
export const engineVersion = (): string => {
  try {
    return versionOf(readFileSync(require.resolve('@mihari/cloudmap/package.json'), 'utf8'));
  } catch {
    return UNKNOWN;
  }
};
