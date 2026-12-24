// SPDX-License-Identifier: MIT

/**
 * Where the agent's private key lives.
 *
 * The key is the agent's identity: whoever holds it can sign topology for this
 * scope. It therefore lives in exactly three places — an environment variable
 * (a masked CI variable), a `0600` file the agent owns, or the Kubernetes
 * Secret a pod is told about. It is never a command-line argument, never a log
 * line and never part of any message the agent prints.
 *
 * A restart persists nothing else: the sequence number comes from the clock and
 * the configuration comes from the server, so the key is the agent's only
 * state. Where it is kept is a {@link KeypairStore}: a file on a host, the
 * Secret the Helm chart names in a pod (`secret-keypair-store.ts`).
 */
import { constants } from 'node:fs';
import { access, chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { exportPrivateKeySeed, generateKeyPair } from '@mihari/cloudmap/protocol';

import { authError } from '../errors.js';
import { KEY_ENV_DEFAULT, resolveSigningKey } from '../push/credentials.js';
import type { SigningIdentity } from '../push/credentials.js';

/** Mode the key file is created with, and the only one that raises no warning. */
export const KEY_FILE_MODE = 0o600;
/** Mode the directory holding it is created with. */
export const KEY_DIR_MODE = 0o700;

/** How many times, and how far apart, a key file found empty is read again before it is taken over. */
const EMPTY_READS = 5;
const EMPTY_READ_MS = 50;

/** Default path of the key file on a host install. */
export const defaultKeyPath = (): string => join(homedir(), '.mihari', 'cloudmap-agent.key');

/** `true` when a mode grants nothing to group or others. */
export const isPrivateMode = (mode: number): boolean => (mode & 0o077) === 0;

/** Somewhere a seed can be kept. */
export interface KeypairStore {
  /** Where the key is, for the operator. Never the key itself. */
  readonly describe: string;
  /** The stored base64 seed, or `undefined` when the store is empty. */
  readonly read: () => Promise<string | undefined>;
  /** Stores a base64 seed, replacing whatever was there: a rotation. */
  readonly write: (seed: string) => Promise<void>;
  /**
   * Proves a seed could be written, without writing one. A rotation asks
   * before it tells the server: once the server has the new key, a store that
   * refuses it has locked the agent out.
   */
  readonly checkWritable: () => Promise<void>;
  /**
   * Stores `seed` if the store holds no key, and answers with the seed it
   * holds afterwards: `seed`, or the one another agent stored first. Two
   * agents that start together must end with one key, not each with its own.
   */
  readonly storeIfEmpty: (seed: string) => Promise<string>;
}

/** A store backed by one `0600` file. */
export const fileKeypairStore = (path: string): KeypairStore => ({
  describe: `key file ${path}`,
  read: async () => {
    try {
      const text = (await readFile(path, 'utf8')).trim();
      return text === '' ? undefined : text;
    } catch {
      return undefined;
    }
  },
  write: async (seed: string) => {
    await mkdir(dirname(path), { recursive: true, mode: KEY_DIR_MODE });
    await writeFile(path, `${seed}\n`, { encoding: 'utf8', mode: KEY_FILE_MODE });
    await chmod(path, KEY_FILE_MODE);
  },
  checkWritable: async () => {
    await mkdir(dirname(path), { recursive: true, mode: KEY_DIR_MODE });
    await access(dirname(path), constants.W_OK);
    try {
      await access(path, constants.W_OK);
    } catch (error) {
      // No file yet is fine: the directory was just shown to take one.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  },
  storeIfEmpty: async (seed: string) => {
    await mkdir(dirname(path), { recursive: true, mode: KEY_DIR_MODE });
    try {
      // `wx`: the file is created or the call fails, in one step.
      await writeFile(path, `${seed}\n`, { encoding: 'utf8', mode: KEY_FILE_MODE, flag: 'wx' });
      await chmod(path, KEY_FILE_MODE);
      return seed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    // Another agent created the file. Its content can be a moment behind its
    // creation, so an empty read is not yet an empty file.
    for (let attempt = 0; attempt < EMPTY_READS; attempt += 1) {
      const held = (await readFile(path, 'utf8')).trim();
      if (held !== '') return held;
      await new Promise<void>((resolve) => setTimeout(resolve, EMPTY_READ_MS));
    }
    // Nobody is writing it: an empty file is not a key, and `read` already says so.
    await writeFile(path, `${seed}\n`, { encoding: 'utf8', mode: KEY_FILE_MODE });
    await chmod(path, KEY_FILE_MODE);
    // Read back: if another agent took the same abandoned file over, the key
    // in the file is the one both must sign with.
    return (await readFile(path, 'utf8')).trim();
  },
});

/** Where {@link resolveAgentKey} looks. */
export interface AgentKeyRequest {
  /** Environment variable holding the base64 seed. */
  readonly keyEnv?: string | undefined;
  /** File the agent may read, and create when the variable is unset. */
  readonly keyFile?: string | undefined;
  /** Where the key is kept instead of `keyFile`: the Secret a pod is given. */
  readonly store?: KeypairStore | undefined;
  /** The environment to read; defaults to the process one. */
  readonly environment?: Readonly<Record<string, string | undefined>> | undefined;
}

/** The identity the agent will sign with, and where it came from. */
export interface ResolvedAgentKey {
  readonly identity: SigningIdentity;
  /** Human-readable origin: the variable name, the file path or the store's description. */
  readonly origin: string;
  /** Where a rotated key is written, when there is such a place: never for a key that came from the variable. */
  readonly store?: KeypairStore | undefined;
  /** `true` when a new key pair was generated and stored on this start. */
  readonly created: boolean;
  /** Non-fatal remarks for the operator; never contain key material. */
  readonly warnings: readonly string[];
}

/**
 * The identity a store holds now. A running agent asks when the server refuses
 * the key it read at its start: a rotation may have replaced it since.
 *
 * @param store - where the key is kept.
 * @param keyEnv - the variable name the seed is registered for redaction under.
 * @returns the identity, or `undefined` when the store is empty.
 */
export const identityIn = async (store: KeypairStore, keyEnv: string = KEY_ENV_DEFAULT): Promise<SigningIdentity | undefined> => {
  const seed = await store.read();
  return seed === undefined ? undefined : await resolveSigningKey({ keyEnv, seed });
};

const modeWarning = async (path: string): Promise<readonly string[]> => {
  try {
    const mode = (await stat(path)).mode & 0o777;
    return isPrivateMode(mode) ? [] : [`${path} is mode ${mode.toString(8)}; the agent key must be 0600 (chmod 600 it)`];
  } catch {
    return [];
  }
};

/**
 * Resolves the signing identity: the environment variable first, then the
 * store — the one given, else the key file.
 *
 * @param request - variable name, file path or store, and the environment to read.
 * @returns the identity, its origin and whether it was created now.
 * @throws CliError with exit code 4 when there is no key and nowhere to make one in.
 */
export const resolveAgentKey = async (request: AgentKeyRequest): Promise<ResolvedAgentKey> => {
  const keyEnv = request.keyEnv ?? KEY_ENV_DEFAULT;
  const environment = request.environment ?? process.env;
  const fromEnv = (environment[keyEnv] ?? '').trim();
  if (fromEnv !== '') {
    // A key from the variable is not the agent's to store or to rotate: the
    // next start reads the variable again, whatever a file or a Secret holds
    // by then. A store named beside it is said to be unused rather than
    // silently ignored.
    const warnings =
      request.store === undefined
        ? []
        : [`${keyEnv} is set, so the key is taken from it and the ${request.store.describe} is not used; unset ${keyEnv} to keep the key there`];
    return { identity: await resolveSigningKey({ keyEnv, seed: fromEnv }), origin: keyEnv, created: false, warnings };
  }

  const path = request.keyFile;
  if (request.store === undefined && (path === undefined || path === '')) {
    throw authError(
      'E_AGENT_KEY_MISSING',
      `no agent key: set ${keyEnv} to a base64 seed from "cloudmap keygen --ci", or pass --key-file <path> to let the agent keep one`,
    );
  }

  const store = request.store ?? fileKeypairStore(path ?? '');
  const origin = request.store === undefined ? (path ?? '') : store.describe;
  const warnings = request.store === undefined ? await modeWarning(path ?? '') : [];
  const stored = await store.read();
  if (stored !== undefined) {
    return { identity: await resolveSigningKey({ keyEnv, seed: stored }), origin, store, created: false, warnings };
  }

  const seed = await exportPrivateKeySeed((await generateKeyPair()).privateKey);
  const held = await store.storeIfEmpty(seed);
  return { identity: await resolveSigningKey({ keyEnv, seed: held }), origin, store, created: held === seed, warnings: [] };
};
