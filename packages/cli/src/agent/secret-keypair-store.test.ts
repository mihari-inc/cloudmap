// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CliError, authError } from '../errors.js';
import { EXIT_AUTH } from '../usage.js';
import { E_KEY_SECRET_FORBIDDEN } from './in-cluster-secret-api.js';
import { resolveAgentKey } from './keypair-store.js';
import { E_KEY_SECRET_UNAVAILABLE, secretKeypairStore } from './secret-keypair-store.js';
import type { SecretApi, SecretState } from './secret-keypair-store.js';

const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
const OTHER_SEED = 'tR2bN0mVh7m6mQ0m5i9Vb0aUuFh1B8x0oJ0Jm3n1b2Y=';
const REF = { namespace: 'mihari', name: 'mihari-collector-cloudmap-agent-key' };

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const plain = (encoded: string | undefined): string => Buffer.from(encoded ?? '', 'base64').toString('utf8');

/** A Secret as the API server keeps it: versioned, and patched only when the version asked for is the current one. */
const fakeSecret = (initial: Readonly<Record<string, string>> | null = {}) => {
  const state = { exists: initial !== null, data: { ...(initial ?? {}) }, version: 1, patches: 0, gets: 0, probes: 0 };
  const api: SecretApi = {
    get: async (): Promise<SecretState | undefined> => {
      state.gets += 1;
      return state.exists ? { resourceVersion: String(state.version), data: { ...state.data } } : undefined;
    },
    patch: async (data, resourceVersion): Promise<boolean> => {
      if (resourceVersion !== undefined && resourceVersion !== String(state.version)) return false;
      state.patches += 1;
      state.data = { ...state.data, ...data };
      state.version += 1;
      return true;
    },
    probe: async (): Promise<void> => {
      state.probes += 1;
    },
  };
  return { api, state };
};

describe('secretKeypairStore', () => {
  it('reads the seed the Secret holds, and nothing from an empty one', async () => {
    expect(await secretKeypairStore(REF, fakeSecret({ seed: b64(SEED) }).api).read()).toBe(SEED);
    expect(await secretKeypairStore(REF, fakeSecret({}).api).read()).toBeUndefined();
  });

  it('keeps a first key with its fingerprint, on the condition that the Secret is still empty', async () => {
    const secret = fakeSecret({});

    const kept = await secretKeypairStore(REF, secret.api).storeIfEmpty(SEED);

    expect(kept).toBe(SEED);
    expect(plain(secret.state.data['seed'])).toBe(SEED);
    // What an administrator compares with the one Mihari shows, without the key.
    expect(plain(secret.state.data['fingerprint'])).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4})+$/);
    expect(plain(secret.state.data['fingerprint'])).not.toContain(SEED);
  });

  it('takes the key another agent stored first rather than replacing it', async () => {
    const secret = fakeSecret({});
    const store = secretKeypairStore(REF, {
      ...secret.api,
      // The other agent's write lands between this one's read and its write.
      patch: async (data, resourceVersion) => {
        if (secret.state.patches === 0) await secret.api.patch({ seed: b64(OTHER_SEED) });
        return secret.api.patch(data, resourceVersion);
      },
    });

    const kept = await store.storeIfEmpty(SEED);

    expect(kept).toBe(OTHER_SEED);
    expect(plain(secret.state.data['seed'])).toBe(OTHER_SEED);
    expect(secret.state.patches).toBe(1);
  });

  it('tries again when the Secret moved under it without a key in it', async () => {
    const secret = fakeSecret({});
    let moved = false;
    const store = secretKeypairStore(REF, {
      ...secret.api,
      // A `helm upgrade` relabels the kept Secret between this agent's read and its write.
      patch: async (data, resourceVersion) => {
        if (!moved) {
          moved = true;
          secret.state.version += 1;
        }
        return secret.api.patch(data, resourceVersion);
      },
    });

    expect(await store.storeIfEmpty(SEED)).toBe(SEED);
    expect(plain(secret.state.data['seed'])).toBe(SEED);
  });

  it('stops after three lost races rather than looping on a Secret that keeps moving', async () => {
    const secret = fakeSecret({});
    let attempts = 0;
    const store = secretKeypairStore(REF, {
      ...secret.api,
      patch: async () => {
        attempts += 1;
        return false;
      },
    });

    await expect(store.storeIfEmpty(SEED)).rejects.toThrow(/kept changing/);
    expect(attempts).toBe(3);
  });

  it('leaves a key that is already there alone', async () => {
    const secret = fakeSecret({ seed: b64(OTHER_SEED) });

    expect(await secretKeypairStore(REF, secret.api).storeIfEmpty(SEED)).toBe(OTHER_SEED);
    expect(secret.state.patches).toBe(0);
  });

  it('replaces the key on a rotation, fingerprint included', async () => {
    const secret = fakeSecret({ seed: b64(OTHER_SEED), fingerprint: b64('OLD') });

    await secretKeypairStore(REF, secret.api).write(SEED);

    expect(plain(secret.state.data['seed'])).toBe(SEED);
    expect(plain(secret.state.data['fingerprint'])).not.toBe('OLD');
  });

  it('tries a rotation write again when the API server could not be asked: the server already expects the new key', async () => {
    const secret = fakeSecret({ seed: b64(OTHER_SEED) });
    const pauses: number[] = [];
    let failures = 2;
    const store = secretKeypairStore(
      REF,
      {
        ...secret.api,
        patch: async (data, resourceVersion) => {
          if (failures > 0) {
            failures -= 1;
            throw new CliError(E_KEY_SECRET_UNAVAILABLE, 'the API server answered HTTP 503');
          }
          return secret.api.patch(data, resourceVersion);
        },
      },
      async (ms) => {
        pauses.push(ms);
      },
    );

    await store.write(SEED);

    expect(plain(secret.state.data['seed'])).toBe(SEED);
    expect(pauses).toHaveLength(2);
  });

  it('does not take a rotation write that lost to another writer for a stored key', async () => {
    const secret = fakeSecret({ seed: b64(OTHER_SEED) });
    let attempts = 0;
    const store = secretKeypairStore(
      REF,
      {
        ...secret.api,
        // The API server answers a conflict: nothing was written.
        patch: async () => {
          attempts += 1;
          return false;
        },
      },
      async () => undefined,
    );

    await expect(store.write(SEED)).rejects.toMatchObject({ code: E_KEY_SECRET_UNAVAILABLE });
    expect(attempts).toBe(3);
    expect(plain(secret.state.data['seed'])).toBe(OTHER_SEED);
  });

  it('does not try a refused write again: a missing right does not come back by waiting', async () => {
    const secret = fakeSecret({ seed: b64(OTHER_SEED) });
    let attempts = 0;
    const store = secretKeypairStore(
      REF,
      {
        ...secret.api,
        patch: async () => {
          attempts += 1;
          throw authError(E_KEY_SECRET_FORBIDDEN, 'not allowed');
        },
      },
      async () => undefined,
    );

    await expect(store.write(SEED)).rejects.toMatchObject({ code: E_KEY_SECRET_FORBIDDEN });
    expect(attempts).toBe(1);
  });

  it('proves the Secret can be written without writing it, before a rotation is sent', async () => {
    const secret = fakeSecret({ seed: b64(SEED) });

    await secretKeypairStore(REF, secret.api).checkWritable();

    expect(secret.state.probes).toBe(1);
    expect(secret.state.patches).toBe(0);
  });

  it('says the chart creates the Secret when there is none, since the agent may not', async () => {
    const store = secretKeypairStore(REF, fakeSecret(null).api);

    await expect(store.read()).rejects.toMatchObject({ exitCode: EXIT_AUTH });
    await expect(store.storeIfEmpty(SEED)).rejects.toThrow(/mihari\/mihari-collector-cloudmap-agent-key.*does not exist/);
  });

  it('names where the key is without ever holding it in its description', async () => {
    const store = secretKeypairStore(REF, fakeSecret({ seed: b64(SEED) }).api);

    expect(store.describe).toBe('Secret mihari/mihari-collector-cloudmap-agent-key');
    expect(JSON.stringify(store)).not.toContain(SEED);
  });
});

describe('resolveAgentKey, with a store', () => {
  it('generates a key once, keeps it in the store and reuses it at the next start', async () => {
    const secret = fakeSecret({});
    const store = secretKeypairStore(REF, secret.api);

    const first = await resolveAgentKey({ keyEnv: 'TEST_KEY', environment: {}, store });
    const again = await resolveAgentKey({ keyEnv: 'TEST_KEY', environment: {}, store });

    expect(first.created).toBe(true);
    expect(first.origin).toBe(store.describe);
    expect(again.created).toBe(false);
    expect(again.identity.agentId).toBe(first.identity.agentId);
    expect(secret.state.patches).toBe(1);
  });

  it('does not claim to have created a key it took from another agent', async () => {
    const secret = fakeSecret({});
    const store = secretKeypairStore(REF, secret.api);
    const raced = { ...store, read: async () => undefined, storeIfEmpty: async () => OTHER_SEED };

    const resolved = await resolveAgentKey({ keyEnv: 'TEST_KEY', environment: {}, store: raced });

    expect(resolved.created).toBe(false);
  });

  it('still takes the variable first and leaves the Secret alone: a key from a variable is not the agent\'s to rotate', async () => {
    const secret = fakeSecret({ seed: b64(OTHER_SEED) });
    const store = secretKeypairStore(REF, secret.api);

    const resolved = await resolveAgentKey({ keyEnv: 'TEST_KEY', environment: { TEST_KEY: SEED }, store });

    expect(resolved.origin).toBe('TEST_KEY');
    // The next start would read the variable again, so a rotation has nowhere to go.
    expect(resolved.store).toBeUndefined();
    expect(secret.state.gets).toBe(0);
    expect(resolved.warnings.join(' ')).toMatch(/TEST_KEY is set.*Secret mihari\/mihari-collector-cloudmap-agent-key is not used/);
  });
});
