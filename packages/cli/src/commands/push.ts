// SPDX-License-Identifier: MIT

/**
 * `cloudmap push <graph.json> --url …` — sends a snapshot to an ingest endpoint.
 *
 * The order is normative: `GET config` (token only) tells the agent the
 * `sourceId` every signature is bound to; a signed `hello` control message
 * registers the `(source, agent)` pair **before the first chunk** and is re-sent
 * whenever the server answers `403 HELLO_REQUIRED`; then the gzipped, signed
 * chunks. An unknown pair comes back `202 { accepted: false, scopeStatus:
 * 'pending' }`: the fingerprint an administrator must confirm is printed and the
 * command exits 5.
 *
 * The snapshot is re-scrubbed here before anything is signed. The importers
 * already scrub, but `push` is an ingest path in its own right and its input is
 * a file anyone may have written: this is the last place a secret can be caught
 * before it leaves the machine.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { scrub, validateSnapshot } from '@mihari/cloudmap';
import type { Snapshot } from '@mihari/cloudmap';
import { FIRST_SEQ, displayFingerprint, isValidSeq } from '@mihari/cloudmap/protocol';
import type { EnvelopeKind } from '@mihari/cloudmap/protocol';

import type { CliCommand } from '../command.js';
import { CliError, refusedError } from '../errors.js';
import { readJsonFile } from '../files.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { acceptedOf, configOf, failureFor, fetchConfig, sourceIdOf } from '../push/client.js';
import type { IngestResponse } from '../push/client.js';
import {
  KEY_ENV_DEFAULT,
  TOKEN_ENV_DEFAULT,
  assertNoSecretsOnCommandLine,
  resolveSigningKey,
  resolveToken,
} from '../push/credentials.js';
import type { SigningIdentity } from '../push/credentials.js';
import { URL_ENV, resolveEndpoint } from '../push/endpoint.js';
import { buildEnvelope, buildHello, scopeOf } from '../push/envelope.js';
import type { AgentIdentity } from '../push/envelope.js';
import { reportRedactions } from '../push/redactions.js';
import { prepareChunks, sendChunk, sendControl } from '../push/session.js';
import type { PreparedChunk, SessionConfig } from '../push/session.js';
import { EXIT_OK } from '../usage.js';
import { cliVersion, engineVersion } from '../version.js';

/** `--kind` was neither `live` nor `declared`. */
export const E_PUSH_KIND = 'E_PUSH_KIND';
/** `--seq` is not a positive integer. */
export const E_PUSH_SEQ = 'E_PUSH_SEQ';
/** The server answered `202` without accepting anything. */
export const E_PUSH_PENDING = 'E_PUSH_PENDING';
/** The envelope produced no chunk to send. */
export const E_PUSH_EMPTY = 'E_PUSH_EMPTY';

/** `--kind` values and the envelope kind each maps to. */
export const PUSH_KINDS: Readonly<Record<string, EnvelopeKind>> = Object.freeze({ live: 'snapshot', declared: 'declared' });
/** Server code that means "send hello first". */
export const HELLO_REQUIRED = 'HELLO_REQUIRED';

const meta = { name: 'push', description: 'Send a snapshot to an ingest endpoint, signed' };

const args = {
  file: { type: 'positional', description: 'Snapshot to push', valueHint: 'graph.json' },
  url: { type: 'string', description: `Ingest base URL (default: the context's, else $${URL_ENV})` },
  context: { type: 'string', description: 'Named context from ~/.config/cloudmap/config.json' },
  kind: { type: 'string', description: `Message kind (${Object.keys(PUSH_KINDS).join('|')})`, default: 'live' },
  ref: { type: 'string', description: 'Commit sha or serial recorded with a declared push' },
  seq: { type: 'string', description: 'Sequence number, strictly increasing per agent', default: String(FIRST_SEQ) },
  keyEnv: { type: 'string', description: `Environment variable holding the base64 signing seed (default ${KEY_ENV_DEFAULT})` },
  keyFile: { type: 'string', description: 'File holding the base64 signing seed (0600)' },
  tokenEnv: { type: 'string', description: `Environment variable holding the ingest token (default ${TOKEN_ENV_DEFAULT})` },
  tokenFile: { type: 'string', description: 'File holding the ingest token' },
  tokenStdin: { type: 'boolean', description: 'Read the ingest token from stdin', default: false },
} satisfies ArgsDef;

/** Everything one push needs, resolved once. */
interface PushContext {
  readonly baseUrl: string;
  readonly token: string;
  readonly sourceId: string;
  readonly key: SigningIdentity;
  readonly agent: AgentIdentity;
  readonly snapshot: Snapshot;
  readonly kind: EnvelopeKind;
  readonly seq: number;
}

/** The wire conversation this push belongs to. */
const sessionOf = (context: PushContext): SessionConfig => ({
  baseUrl: context.baseUrl,
  token: context.token,
  sourceId: context.sourceId,
  key: context.key,
  agent: context.agent,
  scope: scopeOf(context.snapshot).externalId,
});

/** Sends the signed `hello`; returns the response for the caller to classify. */
const sendHello = async (context: PushContext): Promise<IngestResponse> =>
  await sendControl(sessionOf(context), 'hello', buildHello(context.snapshot, context.agent), context.seq);

/** Handles the `hello` answer; throws on a pending scope or any failure. */
const hello = async (context: PushContext, io: CliIo): Promise<void> => {
  const response = await sendHello(context);
  if (response.status >= 400) throw failureFor('hello', response);

  const status = configOf(response.body).scopeStatus;
  if (acceptedOf(response.body) === false || status === 'pending') {
    line(io, `Fingerprint: ${displayFingerprint(context.agent.id)}`);
    note(io, `The scope is ${status ?? 'not approved'}: an administrator must confirm that fingerprint before this agent is accepted.`);
    throw refusedError(E_PUSH_PENDING, `scope ${status ?? 'not approved'}; nothing was sent`);
  }
  note(io, `hello accepted; scope ${status ?? 'active'}`);
};

/** Sends one chunk, re-sending `hello` once if the server asks for it. */
const pushChunk = async (context: PushContext, chunk: PreparedChunk, io: CliIo): Promise<IngestResponse> => {
  const send = async (): Promise<IngestResponse> => await sendChunk(sessionOf(context), context.kind, chunk);

  const first = await send();
  if (first.status !== 403 || first.errorCode !== HELLO_REQUIRED) return first;

  note(io, 'server does not know this agent yet; re-sending hello');
  await hello(context, io);
  return await send();
};

/** Chunks, compresses, signs and sends the envelope. */
const sendEnvelope = async (context: PushContext, io: CliIo): Promise<IngestResponse> => {
  const envelope = buildEnvelope({
    snapshot: context.snapshot,
    agent: context.agent,
    kind: context.kind,
    seq: context.seq,
    ref: context.snapshot.ref,
  });
  const chunks = await prepareChunks(sessionOf(context), envelope);

  let last: IngestResponse | undefined;
  for (const chunk of chunks) {
    const response = await pushChunk(context, chunk, io);
    if (response.status >= 400) throw failureFor(`chunk ${String(chunk.index + 1)}/${String(chunk.total)}`, response);
    note(io, `chunk ${String(chunk.index + 1)}/${String(chunk.total)} accepted (${String(response.status)})`);
    last = response;
  }
  // `chunkEnvelope` always yields at least one group today; enforced rather than cast,
  // so a future change there fails here instead of reading `.body` off `undefined`.
  if (last === undefined) throw new CliError(E_PUSH_EMPTY, 'the envelope produced no chunk to send; nothing was pushed');
  return last;
};

/** Validates `--kind` and `--seq`. */
const resolveMessage = (parsed: ReturnType<typeof parseArgs<typeof args>>): { readonly kind: EnvelopeKind; readonly seq: number } => {
  const kind = PUSH_KINDS[parsed.kind ?? 'live'];
  if (kind === undefined) {
    throw new CliError(E_PUSH_KIND, `unknown --kind "${parsed.kind ?? ''}"; use ${Object.keys(PUSH_KINDS).join(' or ')}`);
  }
  const seq = Number.parseInt(parsed.seq ?? String(FIRST_SEQ), 10);
  if (!isValidSeq(seq)) throw new CliError(E_PUSH_SEQ, `--seq must be a positive integer, got "${parsed.seq ?? ''}"`);
  return { kind, seq };
};

/** Resolves the endpoint, the credentials and the `sourceId` every signature is bound to. */
const prepare = async (parsed: ReturnType<typeof parseArgs<typeof args>>, snapshot: Snapshot): Promise<PushContext> => {
  const { kind, seq } = resolveMessage(parsed);
  const { baseUrl, token, context } = await resolveEndpoint(parsed);
  const key = await resolveSigningKey({
    keyEnv: parsed.keyEnv ?? context?.keyEnv ?? KEY_ENV_DEFAULT,
    keyFile: parsed.keyFile ?? context?.keyFile,
  });

  const config = await fetchConfig(baseUrl, token, scopeOf(snapshot).externalId);
  if (config.status >= 400) throw failureFor('config', config);
  const sourceId = sourceIdOf(config.body);
  if (sourceId === undefined) throw new CliError('E_PUSH_NO_SOURCE_ID', 'the config response carries no sourceId');

  return {
    baseUrl,
    token,
    sourceId,
    key,
    agent: { id: key.agentId, version: cliVersion(), engineVersion: engineVersion(), publicKey: key.publicKey },
    snapshot,
    kind,
    seq,
  };
};

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  assertNoSecretsOnCommandLine(rawArgs);
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const scrubbed = await scrub(validateSnapshot(await readJsonFile(parsed.file ?? '')));
  reportRedactions(scrubbed.redactions, io, 'this snapshot reached push unscrubbed');
  const snapshot = scrubbed.snapshot;

  const context = await prepare(parsed, parsed.ref === undefined ? snapshot : { ...snapshot, ref: parsed.ref });
  note(io, `agent ${displayFingerprint(context.agent.id)} pushing seq ${String(context.seq)} as ${context.kind}`);

  await hello(context, io);
  const last = await sendEnvelope(context, io);

  const config = configOf(last.body);
  line(
    io,
    `accepted seq ${String(context.seq)}: ${String(context.snapshot.resources.length)} resources, ${String(context.snapshot.relationships.length)} relationships`,
  );
  if (config.scopeStatus !== undefined) note(io, `scope ${config.scopeStatus}`);
  return EXIT_OK;
};

/** The `push` command. */
export const command: CliCommand = { meta, args, execute };
