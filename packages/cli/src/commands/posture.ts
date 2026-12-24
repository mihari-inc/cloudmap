// SPDX-License-Identifier: MIT

/**
 * `cloudmap posture` — run a posture scanner IN THE CUSTOMER'S ESTATE, map what it wrote.
 *
 * THE SHAPE OF THIS IS THE WHOLE DESIGN. Mihari does not write a cloud posture scanner:
 * Prowler (Apache-2.0) is the scanner, Kubescape (Apache-2.0) is the optional second one,
 * and cloudmap only MAPS their output onto the findings the product already has. Three
 * consequences, all of them enforced by code rather than by convention:
 *
 *  - THE SCANNER RUNS WHERE THE ESTATE IS, NEVER IN MIHARI'S WORKER. This command runs on
 *    the operator's machine or in their CI, under THEIR identity, exactly like `discover`.
 *    Mihari holds no cloud credential (ADR-2), so there is nowhere in the worker for a
 *    scanner to run even if someone wanted to — `posture-tools-policy.spec.ts` in the app
 *    is the test that keeps it that way.
 *  - NOTHING IS EVER DOWNLOADED. The binary is found (on `PATH`, or where the operator
 *    pointed `CLOUDMAP_PROWLER` / `CLOUDMAP_KUBESCAPE`), verified against
 *    `tools.manifest.json`, and only then executed — the same verify-then-refuse mechanism
 *    `import hcl` uses for `hcl2json`, with the same refusals: MISSING is an install
 *    problem, UNVERIFIED is a decision the operator makes with `--allow-unverified-tool`,
 *    and a MISMATCHED digest is refused whatever the flags say. The manifest ships both
 *    scanners unpinned because pinning needs real archive hashes, and downloading a third
 *    party's archive to hash it is a maintainer's action, never an automated one.
 *  - NO NEW FINDINGS TABLE. The rows this writes are the rows `/v1/security/agent` already
 *    takes, so they flow through `SecurityFindingLifecycleService.applyScan` and inherit
 *    its triage, ownership, history and resolution.
 *
 * `--from <file>` maps a document the operator already has and runs NOTHING, which is how
 * the suite tests the whole path without ever executing a scanner.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { kubescapeToOcsf, mapOcsfToFindings, parseOcsfDocument, postureCheckId, resourceKeyIndex } from '@mihari/cloudmap/posture';
import type { OcsfEvent, PostureReport, PostureSource, ResourceKeyIndex } from '@mihari/cloudmap/posture';
import type { ProviderId, Resource } from '@mihari/cloudmap';

import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import { readJsonFile, writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { EXIT_OK } from '../usage.js';
import { ALLOW_UNVERIFIED_FLAG, readToolPin, resolveTool, toolEnvVar } from './hcl-tool.js';

/** `--provider` names a cloud this build has no check id for. */
export const E_POSTURE_PROVIDER = 'E_POSTURE_PROVIDER';
/** `--source` names a scanner this build does not declare, or one that cannot scan the provider. */
export const E_POSTURE_SOURCE = 'E_POSTURE_SOURCE';
/** The scanner ran but left no document where it said it would write one. */
export const E_POSTURE_OUTPUT = 'E_POSTURE_OUTPUT';
/** `--snapshot` does not point at a document with resources in it. */
export const E_POSTURE_SNAPSHOT = 'E_POSTURE_SNAPSHOT';

/** Schema tag of the document this command writes. */
export const POSTURE_SCHEMA = 'cloudmap.posture/v1';

/** Stem of the file the scanner is told to write inside the throwaway directory. */
export const OUTPUT_STEM = 'cloudmap-posture';

/**
 * How long a scan may take before the child is killed. A posture scan walks every region of
 * every account, which is minutes on a small estate and tens of minutes on a large one, so
 * this is generous where the parser's 30 s is not.
 */
export const POSTURE_TIMEOUT_MS = 45 * 60_000;

/** Largest chatter a scanner may write to stdout; the findings go to a file, not through the pipe. */
export const POSTURE_MAX_BUFFER = 32 * 1024 * 1024;

/** Clouds a posture row can belong to — `chk-cloud-<provider>` exists for each. */
export const POSTURE_PROVIDERS: readonly ProviderId[] = Object.freeze(['aws', 'azure', 'gcp', 'kubernetes'] as const);

/** One declared scanner: which tool, which clouds, how it is invoked and what it leaves behind. */
export interface ScannerSpec {
  /** Name of the entry in `tools.manifest.json`. */
  readonly tool: PostureSource;
  /** Clouds this scanner can scan. */
  readonly providers: readonly ProviderId[];
  /** Arguments, in the order the stub of the test documents them. */
  readonly argv: (provider: ProviderId, directory: string) => readonly string[];
  /** Where the tool leaves its document. */
  readonly output: (directory: string) => string;
  /** How to read that document: OCSF as written, or a report that is adapted into OCSF first. */
  readonly dialect: 'ocsf' | 'kubescape';
}

/**
 * The scanners this build knows.
 *
 * Prowler writes OCSF itself. Kubescape does not — its own report is adapted into the same
 * detection findings before it meets the ONE mapper, because two mappers is how two sources
 * drift into two different ideas of what a finding is.
 */
export const SCANNERS: Readonly<Record<PostureSource, ScannerSpec>> = Object.freeze({
  prowler: {
    tool: 'prowler',
    providers: POSTURE_PROVIDERS,
    argv: (provider, directory) => [provider, '--output-formats', 'json-ocsf', '--output-directory', directory, '--output-filename', OUTPUT_STEM],
    output: (directory) => join(directory, `${OUTPUT_STEM}.ocsf.json`),
    dialect: 'ocsf',
  },
  kubescape: {
    tool: 'kubescape',
    providers: ['kubernetes'],
    argv: (_provider, directory) => ['scan', 'framework', 'nsa', '--format', 'json', '--output', join(directory, `${OUTPUT_STEM}.json`)],
    output: (directory) => join(directory, `${OUTPUT_STEM}.json`),
    dialect: 'kubescape',
  },
});

const meta = { name: 'posture', description: 'Run a posture scanner in this estate and map its findings' };

const args = {
  provider: { type: 'string', description: `Cloud to scan (${POSTURE_PROVIDERS.join('|')})` },
  source: { type: 'string', description: `Scanner to drive (${Object.keys(SCANNERS).join('|')})`, default: 'prowler' },
  from: { type: 'string', description: 'Map a document the scanner already wrote, and run nothing', valueHint: 'findings.ocsf.json' },
  snapshot: { type: 'string', description: 'Snapshot of the same estate, so each finding lands on the resource it is about' },
  out: { type: 'string', description: 'Write the mapped document here (default: stdout)' },
  'allow-unverified-tool': { type: 'boolean', description: 'Run a scanner this build cannot verify against tools.manifest.json', default: false },
} satisfies ArgsDef;

const isProvider = (value: string): value is ProviderId => (POSTURE_PROVIDERS as readonly string[]).includes(value);
const isSource = (value: string): value is PostureSource => Object.hasOwn(SCANNERS, value);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The resource index of a snapshot on disk.
 *
 * Read structurally rather than through `validateSnapshot`, so a blueprint — an authored
 * document with the same identity fields — can position posture findings too. A file that
 * carries no resources is an operator error worth a clear refusal, not a silent empty index.
 */
export const indexOfFile = async (path: string): Promise<ResourceKeyIndex> => {
  const document = await readJsonFile(path);
  const resources = isRecord(document) && Array.isArray(document['resources']) ? document['resources'] : undefined;
  if (resources === undefined) {
    throw new CliError(E_POSTURE_SNAPSHOT, `${path} holds no "resources" array; --snapshot takes a cloudmap snapshot or blueprint`);
  }
  const rows = resources.filter(isRecord).filter((row) => typeof row['id'] === 'string' && typeof row['urn'] === 'string');
  if (rows.length === 0) throw new CliError(E_POSTURE_SNAPSHOT, `${path} holds no resource with an id and a urn; is it a cloudmap document?`);
  return resourceKeyIndex({ resources: rows as unknown as readonly Resource[] });
};

const run = promisify(execFile);

/**
 * Runs one scanner, out of process, and returns the document it wrote.
 *
 * `execFile`, so there is no shell and a path is never a command. The child KEEPS THE
 * CALLER'S ENVIRONMENT, unlike the HCL parser whose environment is stripped: a posture
 * scanner's whole job is to read a cloud as the operator, so it needs the operator's
 * `AWS_PROFILE`, `KUBECONFIG`, `AZURE_*` and the rest. This CLI reads none of them itself
 * and never touches a credential file — it hands the scanner the session it was started in.
 *
 * A NON-ZERO EXIT IS NOT A FAILURE HERE. A posture scanner exits non-zero to say "checks
 * failed", which is the normal outcome of a real estate; the document it wrote decides, and
 * only its absence is an error.
 */
export const runScanner = async (binary: string, spec: ScannerSpec, provider: ProviderId, directory: string): Promise<string> => {
  const output = spec.output(directory);
  await run(binary, [...spec.argv(provider, directory)], {
    timeout: POSTURE_TIMEOUT_MS,
    maxBuffer: POSTURE_MAX_BUFFER,
    encoding: 'utf8',
  }).catch((error: unknown) => {
    if (existsSync(output)) return undefined;
    const stderr = isRecord(error) && typeof error['stderr'] === 'string' ? error['stderr'].trim() : '';
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError(E_POSTURE_OUTPUT, `${spec.tool} wrote no document at ${output}: ${stderr === '' ? message : stderr}`);
  });
  if (!existsSync(output)) {
    throw new CliError(E_POSTURE_OUTPUT, `${spec.tool} exited without writing ${output}; nothing was mapped`);
  }
  return readFile(output, 'utf8');
};

/** Text in, OCSF events out — adapting Kubescape's own report on the way when that is the source. */
export const eventsOf = (text: string, dialect: ScannerSpec['dialect']): readonly OcsfEvent[] => {
  if (dialect === 'ocsf') return parseOcsfDocument(text);
  return kubescapeToOcsf(JSON.parse(text) as unknown);
};

/** The document this command writes: the mapped rows plus what the scan actually covered. */
export const postureDocument = (provider: ProviderId, source: PostureSource, report: PostureReport): Record<string, unknown> => ({
  schema: POSTURE_SCHEMA,
  provider,
  source,
  assetKind: 'cloud',
  checkId: postureCheckId(provider),
  ranCheckIds: report.ranCheckIds,
  findings: report.findings,
  stats: { findings: report.findings.length, passed: report.passed, unresolved: report.unresolved, skipped: report.skipped },
});

/** What `execute` hands over, after citty parsed it. */
export interface PostureArgs {
  readonly provider?: string | undefined;
  readonly source?: string | undefined;
  readonly from?: string | undefined;
  readonly snapshot?: string | undefined;
  readonly out?: string | undefined;
  readonly allowUnverifiedTool?: boolean | undefined;
}

/**
 * Maps one scan.
 *
 * The guards come before anything is executed, on purpose: an operator who typed the wrong
 * provider or the wrong scanner never causes a third-party process to start.
 */
export const runPosture = async (parsed: PostureArgs, io: CliIo): Promise<number> => {
  const provider = parsed.provider ?? '';
  if (!isProvider(provider)) {
    throw new CliError(E_POSTURE_PROVIDER, `no posture check for provider "${provider}"; this build maps ${POSTURE_PROVIDERS.join(', ')}`);
  }
  const requested = parsed.source ?? 'prowler';
  if (!isSource(requested)) {
    throw new CliError(E_POSTURE_SOURCE, `unknown scanner "${requested}"; this build drives ${Object.keys(SCANNERS).join(', ')}`);
  }
  const spec = SCANNERS[requested];
  if (!spec.providers.includes(provider)) {
    throw new CliError(E_POSTURE_SOURCE, `${requested} scans ${spec.providers.join(', ')}, not ${provider}`);
  }
  const index = parsed.snapshot === undefined ? undefined : await indexOfFile(parsed.snapshot);

  let text: string;
  if (parsed.from !== undefined) {
    text = await readFile(parsed.from, 'utf8');
  } else {
    const pin = readToolPin(spec.tool);
    const tool = await resolveTool({ pin, allowUnverified: parsed.allowUnverifiedTool === true });
    if (!tool.verified) note(io, `running an unverified ${spec.tool} (${tool.reason ?? 'unverified'}); accepted with ${ALLOW_UNVERIFIED_FLAG}`);
    note(io, `${spec.tool} is scanning ${provider} with the credentials of this session; cloudmap reads none of them`);
    const directory = await mkdtemp(join(tmpdir(), 'cloudmap-posture-'));
    try {
      text = await runScanner(tool.path, spec, provider, directory);
    } finally {
      // The scanner's raw output can name resources and accounts; it leaves with the directory.
      await rm(directory, { recursive: true, force: true });
    }
  }

  const report = await mapOcsfToFindings(eventsOf(text, spec.dialect), { provider, source: requested, ...(index === undefined ? {} : { index }) });
  await writeText(parsed.out, `${JSON.stringify(postureDocument(provider, requested, report), null, 2)}\n`, io);

  note(io, `${String(report.findings.length)} finding(s) from ${requested}, ${String(report.passed)} check(s) passed, ${String(report.skipped)} event(s) skipped`);
  if (index === undefined) {
    note(io, 'no --snapshot was given, so every finding carries its provider-native id and lands beside the map rather than on it');
  } else if (report.unresolved > 0) {
    note(io, `${String(report.unresolved)} finding(s) name a resource this snapshot does not hold; they keep their provider-native id`);
  }
  note(io, `these rows are what POST /v1/security/agent takes; the finding lifecycle resolves what ${postureCheckId(provider)} stops reporting`);
  return EXIT_OK;
};

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  return runPosture(
    {
      provider: parsed.provider,
      source: parsed.source,
      from: parsed.from,
      snapshot: parsed.snapshot,
      out: parsed.out,
      allowUnverifiedTool: parsed['allow-unverified-tool'],
    },
    io,
  );
};

/** The `posture` command. */
export const command: CliCommand = { meta, args, execute };
