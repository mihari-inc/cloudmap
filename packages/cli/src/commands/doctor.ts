// SPDX-License-Identifier: MIT

/**
 * `cloudmap doctor` — reports the environment: the Node runtime, the optional
 * binaries listed in `tools.manifest.json` and the optional packages the engine
 * can use. Everything it reports is optional, so it exits 0 whatever is missing;
 * only an unexpected failure is an error.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ArgsDef } from 'citty';

import { PROVIDER_NAMES, PROVIDER_PACKAGES } from '../agent/providers.js';
import type { CliCommand } from '../command.js';
import { describeError } from '../errors.js';
import type { CliIo } from '../io.js';
import { line } from '../io.js';
import { EXIT_OK } from '../usage.js';
import { cliVersion, engineVersion } from '../version.js';

/** Name of the manifest of optional binaries. */
export const TOOLS_MANIFEST = 'tools.manifest.json';
/** Node version the package requires. */
export const NODE_FLOOR = '22.13';

/**
 * Optional packages that unlock a capability when installed.
 *
 * The provider rows are derived from {@link PROVIDER_NAMES} rather than restated:
 * doctor is where an operator looks after `discover <provider>` asked them to
 * install something, so a provider the CLI knows and doctor does not would send
 * them looking for a package this screen says nothing about.
 */
export const OPTIONAL_PACKAGES: readonly { readonly name: string; readonly unlocks: string }[] = Object.freeze([
  ...PROVIDER_NAMES.map((name) => ({ name: PROVIDER_PACKAGES[name], unlocks: `discover ${name}` })),
  { name: '@resvg/resvg-js', unlocks: 'render --format png' },
  { name: '@dagrejs/dagre', unlocks: 'CLOUDMAP_LAYOUT_ENGINE=dagre' },
  { name: '@aws-icons/svg', unlocks: 'the full AWS icon set' },
]);

interface ToolPlatform {
  readonly sha256?: string;
}
interface ToolEntry {
  readonly name?: string;
  readonly description?: string;
  readonly version?: string;
  readonly platforms?: Readonly<Record<string, ToolPlatform>>;
}

const meta = { name: 'doctor', description: 'Report Node, optional binaries and optional packages' };
const args = {} satisfies ArgsDef;

const MANIFEST_CANDIDATES = ['../', '../../', '../../../', '../../../../'];

/** First existing `tools.manifest.json` above this module, or `undefined`. */
export const findToolsManifest = (from: string | URL = import.meta.url): string | undefined => {
  for (const up of MANIFEST_CANDIDATES) {
    const candidate = fileURLToPath(new URL(`${up}${TOOLS_MANIFEST}`, from));
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
};

/** `true` when an executable of that name is on `PATH`. */
export const onPath = (name: string, path = process.env.PATH ?? ''): boolean => {
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  return path
    .split(delimiter)
    .filter((directory) => directory !== '')
    .some((directory) => suffixes.some((suffix) => existsSync(join(directory, `${name}${suffix}`))));
};

const readTools = (manifest: string | undefined): readonly ToolEntry[] => {
  if (manifest === undefined) return [];
  const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { readonly tools?: unknown };
  return Array.isArray(parsed.tools) ? (parsed.tools as readonly ToolEntry[]) : [];
};

/**
 * `true` when the manifest pins a sha256 for THIS platform, which is the only digest that
 * could verify the binary a run would actually execute. A digest pinned for another
 * platform proves nothing here, so it does not count.
 */
const pinnedHere = (tool: ToolEntry, platform = `${process.platform}-${process.arch}`): boolean =>
  ((tool.platforms ?? {})[platform]?.sha256 ?? '') !== '';

const row = (label: string, value: string, comment: string): string =>
  `  ${label.padEnd(24)} ${value.padEnd(16)} ${comment}`;

const reportTools = (io: CliIo): void => {
  const manifest = findToolsManifest();
  line(io, `optional binaries (${TOOLS_MANIFEST})`);
  if (manifest === undefined) {
    line(io, row(TOOLS_MANIFEST, 'not found', 'optional: no external binary is required'));
    return;
  }
  try {
    const tools = readTools(manifest);
    if (tools.length === 0) line(io, row('(none listed)', '-', manifest));
    for (const tool of tools) {
      const name = tool.name ?? '(unnamed)';
      const state = onPath(name) ? 'on PATH' : 'not installed';
      const verified = pinnedHere(tool);
      const version = (tool.version ?? '') === '' ? 'no version pinned' : (tool.version ?? '');
      line(io, row(name, state, verified ? `optional, verified (${version}, sha256 pinned)` : `optional, UNVERIFIED (${version}, no sha256 for this platform)`));
    }
    if (tools.some((tool) => !pinnedHere(tool))) {
      line(io, '  an UNVERIFIED tool is refused at run time unless --allow-unverified-tool is passed');
    }
  } catch (error) {
    line(io, row(TOOLS_MANIFEST, 'unreadable', describeError(error)));
  }
};

const reportPackages = (io: CliIo): void => {
  const require = createRequire(import.meta.url);
  line(io, 'optional packages');
  for (const { name, unlocks } of OPTIONAL_PACKAGES) {
    let state = 'not installed';
    try {
      require.resolve(`${name}/package.json`);
      state = 'installed';
    } catch {
      try {
        require.resolve(name);
        state = 'installed';
      } catch {
        state = 'not installed';
      }
    }
    line(io, row(name, state, `optional, unlocks ${unlocks}`));
  }
};

const execute = async (_rawArgs: readonly string[], io: CliIo): Promise<number> => {
  line(io, 'runtime');
  line(io, row('node', process.version, `requires >= ${NODE_FLOOR}`));
  line(io, row('platform', `${process.platform}-${process.arch}`, ''));
  line(io, row('@mihari/cloudmap-cli', cliVersion(), ''));
  line(io, row('@mihari/cloudmap', engineVersion(), 'engine'));
  line(io, '');
  reportTools(io);
  line(io, '');
  reportPackages(io);
  line(io, '');
  line(io, 'Everything above is optional: doctor never fails for a missing optional.');
  return await Promise.resolve(EXIT_OK);
};

/** The `doctor` command. */
export const command: CliCommand = { meta, args, execute };
