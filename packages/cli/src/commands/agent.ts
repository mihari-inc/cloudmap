// SPDX-License-Identifier: MIT

/**
 * `cloudmap agent` — the long-running side of discovery.
 *
 * It discovers on the interval the server hands back in its `202`, pushes only
 * what changed, and keeps nothing between restarts but its key. The three
 * things that make it safe to leave running are enforced here rather than
 * documented: the credentials are checked before the first API call and the run
 * is refused when they can write; the token and the seed are filtered out of
 * every stream the process writes; and the key never appears in `argv`, so `ps`
 * and a crash dump have nothing to show.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { displayFingerprint } from '@mihari/cloudmap/protocol';

import type { CliCommand } from '../command.js';
import { CliError, describeError } from '../errors.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { externalIdSource, openDiscovery } from '../agent/discovery.js';
import type { Discovery, SourceName } from '../agent/discovery.js';
import { AZURE_SUBSCRIPTIONS_ENV, GCP_SCOPE_ENV, isSourceName, SOURCE_NAMES } from '../agent/discovery.js';
import { defaultKeyPath, identityIn, resolveAgentKey } from '../agent/keypair-store.js';
import type { ResolvedAgentKey } from '../agent/keypair-store.js';
import { secretStoreFromEnvironment } from '../agent/in-cluster-secret-api.js';
import { runAgent } from '../agent/loop.js';
import { redacted } from '../agent/redact.js';
import { rotateAgentKey } from '../agent/rotate.js';
import { parseRegions, runSelfCheck, sessionBase } from '../agent/wiring.js';
import { failureFor, fetchConfig, sourceIdOf } from '../push/client.js';
import { KEY_ENV_DEFAULT, TOKEN_ENV_DEFAULT, assertNoSecretsOnCommandLine } from '../push/credentials.js';
import { URL_ENV, resolveEndpoint } from '../push/endpoint.js';
import { ENROLMENT_CODE_ENV, STACK_NONCE_ENV } from '../push/enrol.js';
import type { Endpoint } from '../push/endpoint.js';
import { scopeOf } from '../push/envelope.js';
import type { SessionConfig } from '../push/session.js';
import { EXIT_OK } from '../usage.js';
import { cliVersion } from '../version.js';

/** `--source` named something this build cannot discover. */
export const E_AGENT_SOURCE = 'E_AGENT_SOURCE';
/** A rotation was asked for without the scope it applies to. */
export const E_AGENT_SCOPE = 'E_AGENT_SCOPE';
/** The endpoint answered `config` without a `sourceId`. */
export const E_AGENT_NO_SOURCE_ID = 'E_AGENT_NO_SOURCE_ID';
/** A rotation was asked for with nowhere to keep the key it produces. */
export const E_AGENT_ROTATE_STORE = 'E_AGENT_ROTATE_STORE';
/** The server took the new key and the store did not. */
export const E_AGENT_ROTATE_NOT_STORED = 'E_AGENT_ROTATE_NOT_STORED';

const meta = { name: 'agent', description: 'Discover on the server’s interval and push what changed, until stopped' };

const args = {
  source: { type: 'string', description: `Discovery source (${SOURCE_NAMES.join('|')})`, default: 'file' },
  file: { type: 'string', description: 'Snapshot the "file" source re-reads every cycle' },
  providerModule: { type: 'string', description: 'Load this module instead of the published provider package' },
  scope: { type: 'string', description: `AWS discovery scope (self|account), or the Google Cloud CAI scope (default $${GCP_SCOPE_ENV})` },
  subscriptions: { type: 'string', description: `Comma-separated Azure subscription ids (default $${AZURE_SUBSCRIPTIONS_ENV})` },
  scopeId: { type: 'string', description: 'With --rotate-key: external id of the scope whose key is replaced; discovered when absent' },
  regions: { type: 'string', description: 'Comma-separated region list' },
  roleArn: { type: 'string', description: 'Role the provider adapter assumes' },
  name: { type: 'string', description: 'Display name of the scope' },
  externalIdFile: { type: 'string', description: 'File holding the AssumeRole ExternalId (read by the provider, never by the CLI)' },
  externalIdStdin: { type: 'boolean', description: 'Read the AssumeRole ExternalId from stdin', default: false },
  url: { type: 'string', description: `Ingest base URL (default: the context's, else $${URL_ENV})` },
  context: { type: 'string', description: 'Named context from ~/.config/cloudmap/config.json' },
  keyEnv: { type: 'string', description: `Environment variable holding the base64 signing seed (default ${KEY_ENV_DEFAULT})` },
  keyFile: { type: 'string', description: `File holding the seed, created 0600 when the variable is unset (default ${'~/.mihari/cloudmap-agent.key'})` },
  tokenEnv: { type: 'string', description: `Environment variable holding the ingest token (default ${TOKEN_ENV_DEFAULT})` },
  tokenFile: { type: 'string', description: 'File holding the ingest token' },
  tokenStdin: { type: 'boolean', description: 'Read the ingest token from stdin', default: false },
  enrolCode: { type: 'string', description: `Single-use enrolment code, traded for an ingest token at first contact (default $${ENROLMENT_CODE_ENV})` },
  stackNonce: { type: 'string', description: `Stack nonce minted with that code; both halves are required (default $${STACK_NONCE_ENV})` },
  interval: { type: 'string', description: 'Fallback interval in minutes, used until the server sends one' },
  once: { type: 'boolean', description: 'Run one cycle and exit', default: false },
  maxCycles: { type: 'string', description: 'Stop after this many cycles' },
  rotateKey: { type: 'boolean', description: 'Rotate the agent key against the server and exit', default: false },
  'i-accept-excess-permissions': { type: 'boolean', description: 'Run even when the self-check found permissions the agent does not need', default: false },
} satisfies ArgsDef;

type Parsed = ReturnType<typeof parseArgs<typeof args>>;

const positive = (value: string | undefined, flag: string): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new CliError('E_AGENT_FLAG', `${flag} must be a positive integer, got "${value}"`);
  return parsed;
};

const sourceOf = (parsed: Parsed): SourceName => {
  const value = parsed.source ?? 'file';
  if (!isSourceName(value)) throw new CliError(E_AGENT_SOURCE, `unknown --source "${value}"; use ${SOURCE_NAMES.join(', ')}`);
  return value;
};

const openSource = async (parsed: Parsed): Promise<Discovery> =>
  await openDiscovery({
    source: sourceOf(parsed),
    module: parsed.providerModule,
    file: parsed.file,
    // This process stays up for weeks; §12 expects a dedicated role here.
    longRunning: true,
    scope: parsed.scope,
    name: parsed.name,
    roleArn: parsed.roleArn,
    ...(externalIdSource(parsed.externalIdFile, parsed.externalIdStdin) === undefined
      ? {}
      : { externalId: externalIdSource(parsed.externalIdFile, parsed.externalIdStdin) }),
    ...(parseRegions(parsed.regions) === undefined ? {} : { regions: parseRegions(parsed.regions) }),
    ...(parseRegions(parsed.subscriptions) === undefined ? {} : { subscriptions: parseRegions(parsed.subscriptions) }),
  });

/** The scope a rotation applies to: `--scope-id`, or the one discovery reports. */
const scopeIdFor = async (parsed: Parsed, discovery: Discovery): Promise<string> => {
  if (parsed.scopeId !== undefined && parsed.scopeId !== '') return parsed.scopeId;
  const outcome = await discovery.discover().catch(() => undefined);
  const scope = outcome === undefined ? undefined : scopeOf(outcome.snapshot).externalId;
  if (scope === undefined) throw new CliError(E_AGENT_SCOPE, 'pass --scope-id <externalId>: a rotation names the scope whose key is being replaced');
  return scope;
};

/** `--rotate-key`: one signed-twice message, then the new key replaces the stored one. */
const rotate = async (parsed: Parsed, endpoint: Endpoint, key: ResolvedAgentKey, discovery: Discovery, io: CliIo): Promise<number> => {
  // Checked BEFORE the message is sent: the server refuses the old key from the
  // next request on, so rotating with nowhere to write the new one locks the
  // agent out of its own scope.
  if (key.store === undefined) {
    throw new CliError(
      E_AGENT_ROTATE_STORE,
      `--rotate-key has nowhere to keep the new key: the current one came from ${key.origin}. Pass --key-file <path>, or use "cloudmap keygen --rotate --scope-id <externalId>", which prints the new seed for a masked variable.`,
    );
  }
  // Having a place is not enough when the place is a Secret: a missing right or
  // a missing object is found out here, while the old key is still the one the
  // server accepts.
  await key.store.checkWritable();
  const scope = await scopeIdFor(parsed, discovery);
  const config = await fetchConfig(endpoint.baseUrl, endpoint.token, scope);
  if (config.status >= 400) throw failureFor('config', config);
  const sourceId = sourceIdOf(config.body);
  if (sourceId === undefined) throw new CliError(E_AGENT_NO_SOURCE_ID, 'the config response carries no sourceId');

  const session: SessionConfig = { ...sessionBase(endpoint, key.identity), sourceId, scope };
  const rotated = await rotateAgentKey({ session, seq: Math.floor(Date.now() / 1000) });
  try {
    await key.store.write(rotated.seed);
  } catch (error) {
    // The one outcome that needs a human: the only copy of the new key is
    // lost, and the key the next start presents is the previous one.
    throw new CliError(
      E_AGENT_ROTATE_NOT_STORED,
      `the server now expects a new key, which could not be stored in ${key.store.describe} (${describeError(error)}) and is lost. The agent still holds its previous key ${displayFingerprint(rotated.previousAgentId)}: it is locked out of its scope until an owner or admin arms that key again ("Arm next key" in the Key tab of the source, with this fingerprint).`,
    );
  }
  note(io, `new key stored in ${key.store.describe}`);
  line(io, `Rotated: ${displayFingerprint(rotated.previousAgentId)} -> ${displayFingerprint(rotated.identity.agentId)}`);
  return EXIT_OK;
};

const execute = async (rawArgs: readonly string[], rawIo: CliIo): Promise<number> => {
  assertNoSecretsOnCommandLine(rawArgs);
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const endpoint = await resolveEndpoint(parsed);
  // In a pod the chart names a Secret: the key is kept there, not in a file
  // that the pod's next start would not find.
  const secret = await secretStoreFromEnvironment();
  const key = await resolveAgentKey({
    keyEnv: parsed.keyEnv ?? endpoint.context?.keyEnv ?? KEY_ENV_DEFAULT,
    keyFile: parsed.keyFile ?? endpoint.context?.keyFile ?? defaultKeyPath(),
    ...(secret === undefined ? {} : { store: secret }),
  });
  const io = redacted(rawIo, [endpoint.token]);

  for (const warning of key.warnings) note(io, warning);
  if (key.created) note(io, `generated a new agent key in ${key.origin}; an administrator must approve its fingerprint`);
  line(io, `Fingerprint: ${displayFingerprint(key.identity.agentId)}`);

  const discovery = await openSource(parsed);
  try {
    if (parsed.rotateKey === true) return await rotate(parsed, endpoint, key, discovery, io);
    const coverage = await runSelfCheck(discovery, parsed['i-accept-excess-permissions'] === true, io);
    note(io, `agent ${cliVersion()} discovering ${discovery.describe}`);

    const interval = positive(parsed.interval, '--interval');
    const { store } = key;
    const summary = await runAgent(
      {
        session: sessionBase(endpoint, key.identity),
        discovery,
        coverage,
        // A key the agent keeps can be rotated beside it; one from a variable cannot.
        ...(store === undefined ? {} : { reloadKey: () => identityIn(store) }),
        ...(interval === undefined ? {} : { config: { fullIntervalMin: interval } }),
        maxCycles: parsed.once === true ? 1 : positive(parsed.maxCycles, '--max-cycles'),
      },
      {
        io,
        now: () => Date.now(),
        sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      },
    );
    note(io, `stopped after ${String(summary.cycles)} cycle(s): ${String(summary.pushes)} push(es), ${String(summary.heartbeats)} heartbeat(s)`);
    return summary.exitCode;
  } finally {
    await discovery.close();
  }
};

/** The `agent` command. */
export const command: CliCommand = { meta, args, execute };
