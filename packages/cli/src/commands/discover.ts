// SPDX-License-Identifier: MIT

/**
 * `cloudmap discover <k8s|aws|azure|gcp>` — one discovery pass, from the
 * credentials that are already on this machine.
 *
 * The four provider packages are optional peers loaded by dynamic import, so an
 * installation that only ever imports Terraform state carries neither the
 * Kubernetes client nor twenty AWS SDK clients, and asking for a provider that
 * is not installed prints the one line that fixes it instead of a resolution
 * stack trace. Every provider degrades that same way — the wiring here is what
 * makes a shipped provider package reachable at all.
 *
 * The command is deliberately dull about credentials: it passes none. Whatever
 * the ambient chain of the process provides is what the adapter uses, and the
 * self-check runs before the first inventory call.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { displayFingerprint } from '@mihari/cloudmap/protocol';

import { AZURE_SUBSCRIPTIONS_ENV, GCP_SCOPE_ENV, externalIdSource, openDiscovery, withCoverage } from '../agent/discovery.js';
import type { Discovery, DiscoveryOutcome } from '../agent/discovery.js';
import { defaultKeyPath, resolveAgentKey } from '../agent/keypair-store.js';
import { runAgent } from '../agent/loop.js';
import { redacted } from '../agent/redact.js';
import { parseRegions, runSelfCheck, sessionBase } from '../agent/wiring.js';
import { PROVIDER_NAMES, isProviderName } from '../agent/providers.js';
import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import { writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { KEY_ENV_DEFAULT, TOKEN_ENV_DEFAULT, assertNoSecretsOnCommandLine } from '../push/credentials.js';
import { URL_ENV, resolveEndpoint } from '../push/endpoint.js';
import { ENROLMENT_CODE_ENV, STACK_NONCE_ENV } from '../push/enrol.js';
import { EXIT_OK, EXIT_PARTIAL } from '../usage.js';

/** The positional named no known provider. */
export const E_DISCOVER_PROVIDER = 'E_DISCOVER_PROVIDER';

const meta = { name: 'discover', description: 'Discover a live estate through an optional provider package' };

const args = {
  provider: { type: 'positional', description: `Provider to discover (${PROVIDER_NAMES.join('|')})`, valueHint: PROVIDER_NAMES.join('|') },
  output: { type: 'string', alias: 'o', description: 'Write the snapshot here (default: stdout)' },
  push: { type: 'boolean', description: 'Also push the snapshot to an ingest endpoint', default: false },
  providerModule: { type: 'string', description: 'Load this module instead of the published provider package' },
  scope: { type: 'string', description: `AWS discovery scope (self|account), or the Google Cloud CAI scope (default $${GCP_SCOPE_ENV})` },
  subscriptions: { type: 'string', description: `Comma-separated Azure subscription ids (default $${AZURE_SUBSCRIPTIONS_ENV})` },
  regions: { type: 'string', description: 'Comma-separated region list' },
  roleArn: { type: 'string', description: 'Role the provider adapter assumes' },
  name: { type: 'string', description: 'Display name of the scope' },
  externalIdFile: { type: 'string', description: 'File holding the AssumeRole ExternalId (read by the provider, never by the CLI)' },
  externalIdStdin: { type: 'boolean', description: 'Read the AssumeRole ExternalId from stdin', default: false },
  url: { type: 'string', description: `Ingest base URL for --push (default: the context's, else $${URL_ENV})` },
  context: { type: 'string', description: 'Named context from ~/.config/cloudmap/config.json' },
  keyEnv: { type: 'string', description: `Environment variable holding the base64 signing seed (default ${KEY_ENV_DEFAULT})` },
  keyFile: { type: 'string', description: 'File holding the seed, created 0600 when the variable is unset' },
  tokenEnv: { type: 'string', description: `Environment variable holding the ingest token (default ${TOKEN_ENV_DEFAULT})` },
  tokenFile: { type: 'string', description: 'File holding the ingest token' },
  tokenStdin: { type: 'boolean', description: 'Read the ingest token from stdin', default: false },
  enrolCode: { type: 'string', description: `Single-use enrolment code, traded for an ingest token at first contact (default $${ENROLMENT_CODE_ENV})` },
  stackNonce: { type: 'string', description: `Stack nonce minted with that code; both halves are required (default $${STACK_NONCE_ENV})` },
  'i-accept-excess-permissions': { type: 'boolean', description: 'Run even when the self-check found permissions the agent does not need', default: false },
} satisfies ArgsDef;

type Parsed = ReturnType<typeof parseArgs<typeof args>>;

/** How a one-shot push ended, and the output that hides its credentials from then on. */
interface Pushed {
  readonly io: CliIo;
  readonly exitCode: number;
}

/** Pushes what was just discovered, through one cycle of the agent loop. */
const pushOnce = async (parsed: Parsed, outcome: DiscoveryOutcome, discovery: Discovery, rawIo: CliIo): Promise<Pushed> => {
  const endpoint = await resolveEndpoint(parsed);
  const key = await resolveAgentKey({
    keyEnv: parsed.keyEnv ?? endpoint.context?.keyEnv ?? KEY_ENV_DEFAULT,
    keyFile: parsed.keyFile ?? endpoint.context?.keyFile ?? defaultKeyPath(),
  });
  const io = redacted(rawIo, [endpoint.token]);
  line(io, `Fingerprint: ${displayFingerprint(key.identity.agentId)}`);

  // The estate was just read; the loop re-uses that pass instead of discovering twice.
  const once: Discovery = { ...discovery, discover: () => Promise.resolve(outcome) };
  const { exitCode } = await runAgent({ session: sessionBase(endpoint, key.identity), discovery: once, maxCycles: 1 }, {
    io,
    now: () => Date.now(),
    sleep: () => Promise.resolve(),
  });
  return { io, exitCode };
};

const execute = async (rawArgs: readonly string[], rawIo: CliIo): Promise<number> => {
  assertNoSecretsOnCommandLine(rawArgs);
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const provider = parsed.provider ?? '';
  if (!isProviderName(provider)) {
    // "a, b, c or d" rather than "a or b or c or d": the list has four entries now.
    const known = PROVIDER_NAMES.slice(0, -1).join(', ') + ` or ${String(PROVIDER_NAMES.at(-1))}`;
    throw new CliError(E_DISCOVER_PROVIDER, `unknown provider "${provider}"; use ${known}`);
  }

  const discovery = await openDiscovery({
    source: provider,
    module: parsed.providerModule,
    scope: parsed.scope,
    name: parsed.name,
    roleArn: parsed.roleArn,
    ...(externalIdSource(parsed.externalIdFile, parsed.externalIdStdin) === undefined
      ? {}
      : { externalId: externalIdSource(parsed.externalIdFile, parsed.externalIdStdin) }),
    ...(parseRegions(parsed.regions) === undefined ? {} : { regions: parseRegions(parsed.regions) }),
    ...(parseRegions(parsed.subscriptions) === undefined ? {} : { subscriptions: parseRegions(parsed.subscriptions) }),
  });

  try {
    const coverage = await runSelfCheck(discovery, parsed['i-accept-excess-permissions'] === true, rawIo);
    // The rows are merged here rather than inside the loop: this outcome is both
    // what gets written to disk and what `--push` sends, and the two must agree.
    const outcome = withCoverage(await discovery.discover(), coverage);
    const { io, exitCode }: Pushed = parsed.push === true ? await pushOnce(parsed, outcome, discovery, rawIo) : { io: rawIo, exitCode: EXIT_OK };

    if (parsed.push !== true || parsed.output !== undefined) {
      await writeText(parsed.output, `${JSON.stringify(outcome.snapshot, null, 2)}\n`, io);
    }
    note(
      io,
      `${discovery.describe}: ${String(outcome.snapshot.resources.length)} resources, ${String(outcome.snapshot.relationships.length)} relationships, coverage ${outcome.status}`,
    );
    if (outcome.status === 'partial') {
      for (const row of outcome.snapshot.coverage.filter((entry) => entry.status !== 'ok')) {
        note(io, `  ${row.service}${row.region === undefined ? '' : ` (${row.region})`}: ${row.status}${row.error === undefined ? '' : ` — ${row.error}`}`);
      }
    }
    // A push the server did not take is not a success, however complete the estate is.
    if (exitCode !== EXIT_OK) return exitCode;
    return outcome.status === 'partial' ? EXIT_PARTIAL : EXIT_OK;
  } finally {
    await discovery.close();
  }
};

/** The `discover` command. */
export const command: CliCommand = { meta, args, execute };
