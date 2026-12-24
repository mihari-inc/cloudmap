// SPDX-License-Identifier: MIT

/**
 * The agent's key, kept in a Kubernetes Secret.
 *
 * A pod has no disk that outlives it: a key in a file is a new key at every
 * restart, and a new key is an agent the server refuses until an administrator
 * arms it again. The Helm chart therefore creates one empty Secret, names it in
 * `$CLOUDMAP_KEY_SECRET`, and grants `get` and `patch` on that one object —
 * never `create`, which Kubernetes cannot scope to a name. This store writes
 * the key into that object, in place.
 *
 * It knows the Secret through a {@link SecretApi}: one object, read and
 * patched. How the API server is reached is `in-cluster-secret-api.ts`.
 *
 * WHAT IS NEVER PRINTED. The seed, and its base64 form as the API server
 * stores it.
 *
 * WHAT IS TRIED AGAIN. A first write that lost to a change which stored no key
 * (an upgrade relabelling the Secret), and a rotation's write the API server
 * could not take: by then the server expects the new key, and this is its only
 * copy. A refusal is never tried again.
 */
import { displayFingerprint } from '@mihari/cloudmap/protocol';

import { CliError, authError } from '../errors.js';
import { KEY_ENV_DEFAULT, resolveSigningKey } from '../push/credentials.js';
import type { KeypairStore } from './keypair-store.js';

/** Keys of the Secret's `data`. */
export const SEED_KEY = 'seed';
export const FINGERPRINT_KEY = 'fingerprint';

/** The Secret does not exist. */
export const E_KEY_SECRET_MISSING = 'E_KEY_SECRET_MISSING';
/** The API server could not be asked, or answered something else. */
export const E_KEY_SECRET_UNAVAILABLE = 'E_KEY_SECRET_UNAVAILABLE';

/** How many times a first write is tried against a Secret that moves, and a rotation's write against a server that fails. */
const WRITE_ATTEMPTS = 3;
/** Pause before a rotation's write is tried again, multiplied by the attempt. */
const WRITE_RETRY_MS = 1_000;

/** The Secret a key is kept in. */
export interface SecretRef {
  readonly namespace: string;
  readonly name: string;
}

/** A Secret as the API server answers it: its version, and its values still base64. */
export interface SecretState {
  readonly resourceVersion: string;
  readonly data: Readonly<Record<string, string>>;
}

/** What the store needs of the API server: one Secret, read and patched. */
export interface SecretApi {
  /** The Secret, or `undefined` when it does not exist. */
  readonly get: () => Promise<SecretState | undefined>;
  /**
   * Merges `data` into the Secret. With `resourceVersion` the write lands only
   * if the Secret is still at that version.
   *
   * @returns `false` when the version had moved, `true` when the write landed.
   */
  readonly patch: (data: Readonly<Record<string, string>>, resourceVersion?: string) => Promise<boolean>;
  /** Asks whether the Secret may be patched, changing nothing: a dry run. Throws when it may not. */
  readonly probe: () => Promise<void>;
}

/** Waits; injected so a retry is testable without the wait. */
export type Pause = (ms: number) => Promise<void>;

/** The real wait. */
export const wait: Pause = async (ms) => {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
};

const encode = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const decode = (encoded: string | undefined): string => Buffer.from(encoded ?? '', 'base64').toString('utf8').trim();

/** How a Secret is named to the operator. */
export const secretLabel = (ref: SecretRef): string => `Secret ${ref.namespace}/${ref.name}`;

/** The Secret is not there, and the agent may not create it. */
export const missingSecret = (ref: SecretRef): CliError =>
  authError(
    E_KEY_SECRET_MISSING,
    `the ${secretLabel(ref)} does not exist: the chart creates it empty, and the agent is not allowed to create a Secret`,
  );

/** What is written for a seed: the seed, and the fingerprint an administrator compares. */
const entriesFor = async (seed: string): Promise<Readonly<Record<string, string>>> => {
  const identity = await resolveSigningKey({ keyEnv: KEY_ENV_DEFAULT, seed });
  return { [SEED_KEY]: encode(seed), [FINGERPRINT_KEY]: encode(displayFingerprint(identity.agentId)) };
};

const couldNotBeAsked = (error: unknown): boolean => error instanceof CliError && error.code === E_KEY_SECRET_UNAVAILABLE;

/**
 * A store backed by one Secret.
 *
 * @param ref - the Secret.
 * @param api - how it is read and patched.
 * @param pause - the wait between two tries of a rotation's write.
 * @returns the store; nothing is read until it is asked.
 */
export const secretKeypairStore = (ref: SecretRef, api: SecretApi, pause: Pause = wait): KeypairStore => {
  const stateOrThrow = async (): Promise<SecretState> => {
    const state = await api.get();
    if (state === undefined) throw missingSecret(ref);
    return state;
  };
  const seedOf = (state: SecretState): string | undefined => {
    const seed = decode(state.data[SEED_KEY]);
    return seed === '' ? undefined : seed;
  };

  return {
    describe: secretLabel(ref),
    read: async () => seedOf(await stateOrThrow()),
    write: async (seed: string) => {
      const entries = await entriesFor(seed);
      for (let attempt = 1; ; attempt += 1) {
        try {
          // No version is asked for, so a conflict is the API server giving up
          // against another writer: nothing was written, and saying otherwise
          // would report a key as stored that is lost.
          if (await api.patch(entries)) return;
          throw new CliError(E_KEY_SECRET_UNAVAILABLE, `the ${secretLabel(ref)} was being changed by another writer, and the key was not written`);
        } catch (error) {
          if (attempt >= WRITE_ATTEMPTS || !couldNotBeAsked(error)) throw error;
          await pause(WRITE_RETRY_MS * attempt);
        }
      }
    },
    checkWritable: async () => {
      await api.probe();
    },
    storeIfEmpty: async (seed: string) => {
      const entries = await entriesFor(seed);
      for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
        const state = await stateOrThrow();
        // Another agent's key, whenever it got there, is the Secret's: replacing
        // it would lock that agent out.
        const held = seedOf(state);
        if (held !== undefined) return held;
        if (await api.patch(entries, state.resourceVersion)) return seed;
        // The Secret moved between the read and the write. Read it again: it
        // holds a key now, or it was only relabelled and the write is due again.
      }
      throw new CliError(E_KEY_SECRET_UNAVAILABLE, `the ${secretLabel(ref)} kept changing while the key was being stored, and holds no key; start again`);
    },
  };
};
