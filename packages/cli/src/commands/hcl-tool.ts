// SPDX-License-Identifier: MIT

/**
 * The out-of-process HCL parser: found, VERIFIED, then executed — in that order.
 *
 * WHY A BINARY AT ALL. Terraform's language is not JSON, and this project ships no HCL
 * parser (see `@mihari/cloudmap/iac`'s `hcl.ts`): the conversion is delegated to
 * `hcl2json` (tmccombs, MIT), declared in `tools.manifest.json`. Running someone else's
 * executable is the most dangerous thing this CLI does, so it is the most guarded:
 *
 *  - NOTHING IS EVER DOWNLOADED. Not by this file, not by `doctor`, not on first use.
 *    The operator installs the tool; this code only ever looks for one already present,
 *    on `CLOUDMAP_HCL2JSON` or on `PATH`.
 *  - THE MANIFEST DECIDES WHETHER IT MAY RUN. `tools.manifest.json` carries the version
 *    and a per-platform sha256. An EMPTY sha256 means "not pinned yet": the tool is then
 *    UNVERIFIED and this build refuses to execute it unless the operator passes
 *    `--allow-unverified-tool`, which names exactly what they are accepting.
 *  - A MISMATCHED DIGEST IS NEVER ACCEPTED, opt-out or not. "Unpinned" means this build
 *    does not know which binary is correct; "mismatched" means it knows, and this is not
 *    it. The second is a tampering signal and no flag may wave it through.
 *
 * The sha256 fields ship empty on purpose: pinning them requires downloading each
 * platform's release archive from a third party and hashing it, which is a maintainer's
 * action, never an automated one. Until then `cloudmap doctor` reports the tool as
 * unverified, exactly as the manifest's own comment says it should.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import { CliError } from '../errors.js';
import { TOOLS_MANIFEST, findToolsManifest } from './doctor.js';

/** The manifest declares no such tool. */
export const E_TOOL_UNKNOWN = 'E_TOOL_UNKNOWN';
/** The binary is not installed, and this CLI will not fetch one. */
export const E_TOOL_MISSING = 'E_TOOL_MISSING';
/** The binary cannot be verified against the manifest and no opt-out was given. */
export const E_TOOL_UNVERIFIED = 'E_TOOL_UNVERIFIED';
/** The binary's digest is not the pinned one. Refused unconditionally. */
export const E_TOOL_TAMPERED = 'E_TOOL_TAMPERED';
/** The tool ran and failed, or wrote something that is not JSON. */
export const E_TOOL_FAILED = 'E_TOOL_FAILED';

/** The flag an operator passes to accept running a binary this build cannot verify. */
export const ALLOW_UNVERIFIED_FLAG = '--allow-unverified-tool';

/**
 * Environment variable naming a binary explicitly, per declared tool — for an operator who
 * installed it somewhere that is not on `PATH`. A tool the map does not name still gets a
 * predictable variable, so adding one to the manifest never silently loses the escape hatch.
 */
export const TOOL_ENV: Readonly<Record<string, string>> = Object.freeze({
  hcl2json: 'CLOUDMAP_HCL2JSON',
  prowler: 'CLOUDMAP_PROWLER',
  kubescape: 'CLOUDMAP_KUBESCAPE',
});

/** The variable an operator sets to point at `name`'s binary. */
export const toolEnvVar = (name: string): string => TOOL_ENV[name] ?? `CLOUDMAP_${name.toUpperCase().replaceAll('-', '_')}`;

/** Environment variable naming the HCL parser explicitly. */
export const HCL2JSON_ENV = 'CLOUDMAP_HCL2JSON';

/** Longest a conversion may take before it is killed; a `.tf` file is small and a parser is fast. */
export const TOOL_TIMEOUT_MS = 30_000;

/** Largest document the tool may write back. */
export const TOOL_MAX_BUFFER = 32 * 1024 * 1024;

/** What `tools.manifest.json` pins for one tool on THIS platform. */
export interface ToolPin {
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly license: string;
  /** Empty when the version is not pinned yet. */
  readonly version: string;
  /** `darwin-arm64`, `linux-x64`, … — the key the manifest stores digests under. */
  readonly platform: string;
  /** Empty when this platform has no pinned digest. */
  readonly sha256: string;
}

/** A located, checked binary — and whether the check actually proved anything. */
export interface ResolvedTool {
  readonly path: string;
  readonly verified: boolean;
  /** Why it is unverified, in words an operator can act on; absent when verified. */
  readonly reason?: string;
}

/** Everything {@link resolveTool} needs; `lookup` is injected so a test never touches `PATH`. */
export interface ResolveToolOptions {
  readonly pin: ToolPin;
  readonly lookup?: (name: string) => string | undefined;
  readonly allowUnverified?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** `darwin-arm64` — how the manifest keys its per-platform digests. */
export const platformKey = (): string => `${process.platform}-${process.arch}`;

/**
 * The manifest entry for `name`, narrowed to this platform. Reading is synchronous and
 * strict: a missing entry is an error, because a caller asking for a tool the build does
 * not declare has a bug, not a missing install.
 */
export const readToolPin = (name: string, manifestPath = findToolsManifest()): ToolPin => {
  if (manifestPath === undefined) {
    throw new CliError(E_TOOL_UNKNOWN, `${TOOLS_MANIFEST} was not found beside this build, so no external tool may be run`);
  }
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const tools = isRecord(parsed) && Array.isArray(parsed['tools']) ? parsed['tools'] : [];
  const entry = tools.filter(isRecord).find((tool) => tool['name'] === name);
  if (entry === undefined) {
    throw new CliError(E_TOOL_UNKNOWN, `${TOOLS_MANIFEST} declares no tool named "${name}"; this build runs only the binaries it declares`);
  }
  const platform = platformKey();
  const platforms = isRecord(entry['platforms']) ? entry['platforms'] : {};
  const forPlatform = isRecord(platforms[platform]) ? (platforms[platform] as Record<string, unknown>) : {};
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return {
    name,
    description: text(entry['description']),
    source: text(entry['source']),
    license: text(entry['license']),
    version: text(entry['version']),
    platform,
    sha256: text(forPlatform['sha256']),
  };
};

/** First executable of that name on `path`, or `undefined`. Never searches anywhere else. */
export const whichTool = (name: string, path = process.env.PATH ?? ''): string | undefined => {
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const directory of path.split(delimiter).filter((entry) => entry !== '')) {
    for (const suffix of suffixes) {
      const candidate = join(directory, `${name}${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
};

/** sha256 of a file's bytes, lower-case hex — the same digest the manifest stores. */
export const digestOfFile = async (path: string): Promise<string> => createHash('sha256').update(await readFile(path)).digest('hex');

/** The tool's own environment variable first (an operator who said where it is), then `PATH`. */
export const locateTool = (name: string): string | undefined => {
  const explicit = process.env[toolEnvVar(name)];
  if (explicit !== undefined && explicit !== '' && existsSync(explicit)) return explicit;
  return whichTool(name);
};

/**
 * Locates the tool and decides whether it may run.
 *
 * The three outcomes are deliberately different errors: MISSING is an install problem,
 * UNVERIFIED is a policy decision the operator can make with a flag, and TAMPERED is
 * neither — it is refused whatever the flags say.
 */
export const resolveTool = async (options: ResolveToolOptions): Promise<ResolvedTool> => {
  const { pin, allowUnverified = false } = options;
  const lookup = options.lookup ?? locateTool;
  const path = lookup(pin.name);
  if (path === undefined) {
    throw new CliError(
      E_TOOL_MISSING,
      `${pin.name} is not installed. It is an optional external tool (${pin.source}, ${pin.license}); install it yourself and put it on PATH, ` +
        `or point ${toolEnvVar(pin.name)} at it. This CLI never downloads a binary.`,
    );
  }
  const digest = await digestOfFile(path);
  if (pin.sha256 !== '' && digest !== pin.sha256) {
    throw new CliError(
      E_TOOL_TAMPERED,
      `${path} is not the ${pin.name} ${pin.version} this build pins for ${pin.platform}: expected sha256 ${pin.sha256}, got ${digest}. ` +
        `Refusing to run it — ${ALLOW_UNVERIFIED_FLAG} accepts an UNPINNED tool, never a mismatched one.`,
    );
  }
  if (pin.sha256 !== '') return { path, verified: true };

  const reason =
    `${TOOLS_MANIFEST} pins no sha256 for ${pin.name} on ${pin.platform} (version "${pin.version}"), so this build cannot verify ` +
    `that ${path} is the tool it declares`;
  if (!allowUnverified) {
    throw new CliError(
      E_TOOL_UNVERIFIED,
      `${reason}. Pass ${ALLOW_UNVERIFIED_FLAG} to run it anyway, accepting that an unverified third-party binary (${pin.source}, ${pin.license}) ` +
        `executes on this machine with your permissions and reads the files you point it at.`,
    );
  }
  return { path, verified: false, reason };
};

const run = promisify(execFile);

/**
 * Converts ONE `.tf` file, out of process.
 *
 * `execFile` runs the binary directly: there is no shell, so a path is never a command.
 * The child gets a minimal environment — a parser needs no credential, and this way a
 * misbehaving one cannot read the AWS or Kubernetes variables of the session.
 */
export const runHcl2json = async (binary: string, file: string): Promise<unknown> => {
  let stdout: string;
  try {
    const result = await run(binary, [file], {
      timeout: TOOL_TIMEOUT_MS,
      maxBuffer: TOOL_MAX_BUFFER,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ...(process.env.HOME === undefined ? {} : { HOME: process.env.HOME }) },
    });
    stdout = result.stdout;
  } catch (error) {
    const stderr = isRecord(error) && typeof error['stderr'] === 'string' ? error['stderr'].trim() : '';
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError(E_TOOL_FAILED, `hcl2json could not convert ${file}: ${stderr === '' ? message : stderr}`);
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new CliError(E_TOOL_FAILED, `hcl2json wrote something that is not JSON for ${file}; this build reads the JSON hcl2json documents, nothing else`);
  }
};
