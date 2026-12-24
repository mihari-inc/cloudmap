// SPDX-License-Identifier: MIT

/**
 * Credentials of a push: the ingest token and the Ed25519 signing key.
 *
 * Neither is ever accepted as a command-line **value**. `ps`, shell history, CI
 * job logs and systemd unit files all keep a command line, so a secret passed
 * that way is a leaked secret. The token comes from an environment variable, a
 * file or stdin; the signing key from an environment variable or a file.
 */
import { readFile } from 'node:fs/promises';

import { exportPublicKey, fingerprint, importPrivateKeySeed, publicKeyFromPrivate } from '@mihari/cloudmap/protocol';

import { CliError, authError } from '../errors.js';
import { registerSecret } from '../secrets.js';

/** Environment variable holding the ingest token. */
export const TOKEN_ENV_DEFAULT = 'CLOUDMAP_TOKEN';
/** Environment variable holding the base64 Ed25519 seed. */
export const KEY_ENV_DEFAULT = 'CLOUDMAP_AGENT_KEY';

/** A secret was passed as a command-line value. */
export const E_SECRET_ON_COMMAND_LINE = 'E_SECRET_ON_COMMAND_LINE';
/** No token could be resolved. */
export const E_TOKEN_MISSING = 'E_TOKEN_MISSING';
/** No signing key could be resolved, or it is malformed. */
export const E_KEY_MISSING = 'E_KEY_MISSING';

/** Flags that would put a secret in `argv`; each names what to use instead. */
const FORBIDDEN_FLAGS: Readonly<Record<string, string>> = Object.freeze({
  '--token': `set ${TOKEN_ENV_DEFAULT}, or use --token-file <path> / --token-stdin`,
  '--key': `set ${KEY_ENV_DEFAULT} and pass --key-env`,
  '--external-id': 'set CLOUDMAP_EXTERNAL_ID, or use --external-id-file <path> / --external-id-stdin on discover and agent',
});

/**
 * Refuses a run whose command line carries a secret. The offending value is
 * never echoed — only the flag name and the safe alternative.
 */
export const assertNoSecretsOnCommandLine = (rawArgs: readonly string[]): void => {
  for (const [flag, alternative] of Object.entries(FORBIDDEN_FLAGS)) {
    const used = rawArgs.some((argument) => argument === flag || argument.startsWith(`${flag}=`));
    if (used) {
      throw new CliError(
        E_SECRET_ON_COMMAND_LINE,
        `${flag} takes no value: a secret on the command line lands in ps, shell history and CI logs. Instead, ${alternative}.`,
      );
    }
  }
};

/** Where the token may come from. */
export interface TokenSources {
  readonly tokenEnv: string;
  readonly tokenFile?: string | undefined;
  readonly tokenStdin?: boolean | undefined;
}

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

/**
 * The ingest token if one was configured, and `''` when none was.
 *
 * Separate from {@link resolveToken} because a run carrying an enrolment code
 * has a second, legitimate way to obtain a token, and must be able to ask "is
 * one already configured?" without that question being fatal. The stdin and
 * file reads happen here exactly once, so the caller never double-reads stdin.
 */
export const findToken = async (sources: TokenSources): Promise<string> => {
  const fromStdin = sources.tokenStdin === true ? await readStdin() : '';
  const fromFile = sources.tokenFile === undefined ? '' : await readFile(sources.tokenFile, 'utf8');
  const token = (fromStdin || fromFile || process.env[sources.tokenEnv] || '').trim();
  // From here on the token exists in this process; nothing it writes may show it,
  // including text an ingest endpoint chose (`describeResponse` quotes `error.message`).
  registerSecret(token);
  return token;
};

/** Resolves the ingest token; throws with exit code 4 when there is none. */
export const resolveToken = async (sources: TokenSources): Promise<string> => {
  const token = await findToken(sources);
  if (token === '') {
    throw authError(
      E_TOKEN_MISSING,
      `no ingest token: set ${sources.tokenEnv}, or pass --token-file <path> or --token-stdin`,
    );
  }
  return token;
};

/** Where the base64 Ed25519 seed may come from; the file wins over the variable, an in-hand seed over both. */
export interface KeySources {
  /** Environment variable holding the seed (`--key-env`). */
  readonly keyEnv: string;
  /** Path of a file holding the seed (`--key-file`), expected `0600`. */
  readonly keyFile?: string | undefined;
  /** A seed the caller already holds — the agent's key store. Never logged. */
  readonly seed?: string | undefined;
  /**
   * `true` when the caller is deliberately going to print this seed — the one
   * legitimate case, `keygen`, which shows a freshly generated key once so it
   * can be pasted into a masked variable. Any other caller leaves it unset and
   * the seed joins the register, so nothing this process writes can show it.
   */
  readonly printable?: boolean | undefined;
}

/** The agent identity derived from the signing key. */
export interface SigningIdentity {
  readonly privateKey: CryptoKey;
  /** Base64 raw public key — the `X-Cloudmap-Public-Key` value. */
  readonly publicKey: string;
  /** `agent.id`: the fingerprint of the public key. */
  readonly agentId: string;
}

/**
 * Reads the base64 seed from `--key-file` or `keyEnv` and derives the agent identity.
 * The seed is never written to any stream, not even on failure.
 */
export const resolveSigningKey = async (sources: KeySources): Promise<SigningIdentity> => {
  const fromFile = sources.keyFile === undefined || (sources.seed ?? '') !== '' ? '' : await readFile(sources.keyFile, 'utf8');
  const origin = fromFile.trim() === '' ? sources.keyEnv : sources.keyFile ?? sources.keyEnv;
  const seed = (sources.seed || fromFile || process.env[sources.keyEnv] || '').trim();
  if (sources.printable !== true) registerSecret(seed);
  if (seed === '') {
    throw authError(
      E_KEY_MISSING,
      `no signing key: set ${sources.keyEnv} or pass --key-file <path> (generate one with "keygen --ci")`,
    );
  }
  let privateKey: CryptoKey;
  try {
    privateKey = await importPrivateKeySeed(seed);
  } catch {
    throw authError(E_KEY_MISSING, `${origin} is not a base64 32-byte Ed25519 seed`);
  }
  const publicKey = await publicKeyFromPrivate(privateKey);
  return { privateKey, publicKey, agentId: await fingerprint(publicKey) };
};

/** Base64 public key of a key pair, for callers that hold a `CryptoKey`. */
export const publicKeyOf = (key: CryptoKey): Promise<string> => exportPublicKey(key);
