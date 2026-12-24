// SPDX-License-Identifier: MIT

/**
 * `cloudmap keygen [--ci] [--rotate]` — the agent key pair.
 *
 * Without flags it generates one and prints the fingerprint an administrator
 * compares before approving the agent. `--ci` additionally prints the 32-byte
 * private seed as one `CLOUDMAP_AGENT_KEY=<base64>` line, meant for a **masked
 * and protected** CI variable; the seed is never written anywhere else.
 *
 * `--rotate` replaces a key that is already pinned: it signs one `rotate-key`
 * message with both the old and the new key — proof of possession of both, over
 * a preimage containing both — so the server can swap them with no human in the
 * loop. The old key stops being accepted from the next request on, which is why
 * the new seed is printed: it is the only copy.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import {
  displayFingerprint,
  exportPrivateKeySeed,
  exportPublicKey,
  fingerprint,
  generateKeyPair,
} from '@mihari/cloudmap/protocol';

import { rotateAgentKey } from '../agent/rotate.js';
import { sessionBase } from '../agent/wiring.js';
import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { failureFor, fetchConfig, sourceIdOf } from '../push/client.js';
import { KEY_ENV_DEFAULT, TOKEN_ENV_DEFAULT, assertNoSecretsOnCommandLine, resolveSigningKey } from '../push/credentials.js';
import { URL_ENV, resolveEndpoint } from '../push/endpoint.js';
import { EXIT_OK } from '../usage.js';

/** `--rotate` was asked for without the scope whose key is being replaced. */
export const E_KEYGEN_SCOPE = 'E_KEYGEN_SCOPE';
/** The endpoint answered `config` without a `sourceId`. */
export const E_KEYGEN_NO_SOURCE_ID = 'E_KEYGEN_NO_SOURCE_ID';

const meta = {
  name: 'keygen',
  description: 'Generate an Ed25519 agent key pair, or rotate the one a server has pinned',
};

const args = {
  ci: {
    type: 'boolean',
    description: `Also print one ${KEY_ENV_DEFAULT}=<base64 seed> line for a masked CI variable`,
    default: false,
  },
  rotate: { type: 'boolean', description: 'Replace the key a server has pinned (signed with both keys)', default: false },
  scopeId: { type: 'string', description: 'Scope external id whose key is rotated' },
  url: { type: 'string', description: `Ingest base URL (default: the context's, else $${URL_ENV})` },
  context: { type: 'string', description: 'Named context from ~/.config/cloudmap/config.json' },
  keyEnv: { type: 'string', description: `Environment variable holding the current seed (default ${KEY_ENV_DEFAULT})` },
  keyFile: { type: 'string', description: 'File holding the current base64 seed (0600)' },
  tokenEnv: { type: 'string', description: `Environment variable holding the ingest token (default ${TOKEN_ENV_DEFAULT})` },
  tokenFile: { type: 'string', description: 'File holding the ingest token' },
  tokenStdin: { type: 'boolean', description: 'Read the ingest token from stdin', default: false },
} satisfies ArgsDef;

type Parsed = ReturnType<typeof parseArgs<typeof args>>;

/** Prints the seed line and the warning that goes with it. */
const printSeed = (io: CliIo, seed: string): void => {
  line(io, `${KEY_ENV_DEFAULT}=${seed}`);
  note(io, 'Store that line as a masked and protected CI variable; it is the agent’s private key.');
  note(io, 'Anyone holding it can sign snapshots for this agent. It is printed once and never stored.');
};

/** `--rotate`: one signed-twice message against a running endpoint. */
const rotate = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const scope = parsed.scopeId ?? '';
  if (scope === '') {
    throw new CliError(E_KEYGEN_SCOPE, '--rotate needs --scope-id <externalId>: a rotation names the scope whose key is being replaced');
  }
  const endpoint = await resolveEndpoint(parsed);
  const current = await resolveSigningKey({
    keyEnv: parsed.keyEnv ?? endpoint.context?.keyEnv ?? KEY_ENV_DEFAULT,
    keyFile: parsed.keyFile ?? endpoint.context?.keyFile,
  });

  const config = await fetchConfig(endpoint.baseUrl, endpoint.token, scope);
  if (config.status >= 400) throw failureFor('config', config);
  const sourceId = sourceIdOf(config.body);
  if (sourceId === undefined) throw new CliError(E_KEYGEN_NO_SOURCE_ID, 'the config response carries no sourceId');

  const rotated = await rotateAgentKey({
    session: { ...sessionBase(endpoint, current), sourceId, scope },
    seq: Math.floor(Date.now() / 1000),
  });

  line(io, `Fingerprint: ${displayFingerprint(rotated.identity.agentId)}`);
  line(io, `Public key:  ${rotated.identity.publicKey}`);
  note(io, `Rotated from ${displayFingerprint(rotated.previousAgentId)}; the old key is refused from the next request on.`);
  printSeed(io, rotated.seed);
  return EXIT_OK;
};

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  assertNoSecretsOnCommandLine(rawArgs);
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  if (parsed.rotate === true) return await rotate(parsed, io);

  const pair = await generateKeyPair();
  const publicKey = await exportPublicKey(pair.publicKey);

  line(io, `Fingerprint: ${displayFingerprint(await fingerprint(publicKey))}`);
  line(io, `Public key:  ${publicKey}`);

  if (parsed.ci === true) {
    printSeed(io, await exportPrivateKeySeed(pair.privateKey));
  } else {
    note(io, `Run with --ci to also print the private seed as a ${KEY_ENV_DEFAULT} line.`);
  }
  note(io, 'An administrator must confirm the fingerprint above before the first push is accepted.');
  return EXIT_OK;
};

/** The `keygen` command. */
export const command: CliCommand = { meta, args, execute };
