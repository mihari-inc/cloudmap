// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { EXIT_AUTH } from '../usage.js';
import {
  E_KEY_SECRET_FORBIDDEN,
  E_KEY_SECRET_IMMUTABLE,
  E_KEY_SECRET_NO_TOKEN,
  IN_CLUSTER_CA_PATH,
  IN_CLUSTER_NAMESPACE_PATH,
  IN_CLUSTER_TOKEN_PATH,
  KEY_SECRET_ENV,
  inClusterSecretApi,
  secretStoreFromEnvironment,
} from './in-cluster-secret-api.js';
import type { InClusterDeps, SecretRequest } from './in-cluster-secret-api.js';
import { E_KEY_SECRET_UNAVAILABLE } from './secret-keypair-store.js';

const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
const REF = { namespace: 'mihari', name: 'mihari-collector-cloudmap-agent-key' };

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/** The pod's mounted service account, and a transport that records what it is asked. */
const pod = (answer: (request: SecretRequest) => { status: number; body?: string }, env: Record<string, string> = {}) => {
  const requests: SecretRequest[] = [];
  const tokens = ['token-1', 'token-2'];
  const deps: InClusterDeps = {
    env: { KUBERNETES_SERVICE_HOST: '10.96.0.1', KUBERNETES_SERVICE_PORT: '443', ...env },
    readFile: async (path) => {
      if (path === IN_CLUSTER_TOKEN_PATH) return `${tokens[Math.min(requests.length, tokens.length - 1)] ?? ''}\n`;
      if (path === IN_CLUSTER_CA_PATH) return 'CA PEM';
      if (path === IN_CLUSTER_NAMESPACE_PATH) return 'from-the-mount\n';
      throw new Error(`unexpected read of ${path}`);
    },
    pause: async () => undefined,
    request: async (request) => {
      requests.push(request);
      const { status, body } = answer(request);
      return { status, body: body ?? '' };
    },
  };
  return { deps, requests };
};

const secretBody = (data: Record<string, string>, resourceVersion = '41'): string =>
  JSON.stringify({ kind: 'Secret', metadata: { name: REF.name, resourceVersion }, data });

describe('inClusterSecretApi', () => {
  it('reads the one Secret from the API server of its own cluster, as the pod', async () => {
    const { deps, requests } = pod(() => ({ status: 200, body: secretBody({ seed: b64(SEED) }) }));

    const state = await inClusterSecretApi(REF, deps).get();

    expect(state).toEqual({ resourceVersion: '41', data: { seed: b64(SEED) } });
    expect(requests).toEqual([
      {
        method: 'GET',
        url: 'https://10.96.0.1:443/api/v1/namespaces/mihari/secrets/mihari-collector-cloudmap-agent-key',
        headers: { authorization: 'Bearer token-1', accept: 'application/json' },
        ca: 'CA PEM',
      },
    ]);
  });

  it('patches it as a merge patch, tied to the version it read', async () => {
    const { deps, requests } = pod(() => ({ status: 200, body: secretBody({}) }));

    const landed = await inClusterSecretApi(REF, deps).patch({ seed: b64(SEED) }, '41');

    expect(landed).toBe(true);
    expect(requests[0]).toMatchObject({ method: 'PATCH', headers: { 'content-type': 'application/merge-patch+json' } });
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({ metadata: { resourceVersion: '41' }, data: { seed: b64(SEED) } });
  });

  it('reads the token again for every call: a pod token is rotated under it', async () => {
    const { deps, requests } = pod(() => ({ status: 200, body: secretBody({}) }));
    const api = inClusterSecretApi(REF, deps);

    await api.get();
    await api.get();

    expect(requests.map((request) => request.headers['authorization'])).toEqual(['Bearer token-1', 'Bearer token-2']);
  });

  it('answers a missing Secret and a lost race without throwing', async () => {
    expect(await inClusterSecretApi(REF, pod(() => ({ status: 404 })).deps).get()).toBeUndefined();
    expect(await inClusterSecretApi(REF, pod(() => ({ status: 409 })).deps).patch({ seed: b64(SEED) }, '41')).toBe(false);
  });

  it('says which rights are missing when the API server refuses, and never repeats the request', async () => {
    const { deps } = pod(() => ({ status: 403, body: `echo ${b64(SEED)}` }));
    const api = inClusterSecretApi(REF, deps);

    await expect(api.get()).rejects.toMatchObject({ exitCode: EXIT_AUTH });
    const refusal = await api.patch({ seed: b64(SEED) }).catch((error: unknown) => String(error));
    expect(refusal).toMatch(/get and patch/);
    expect(refusal).not.toContain(b64(SEED));
    expect(refusal).not.toContain(SEED);
  });

  it('asks whether it may write as a dry run, which changes nothing', async () => {
    const { deps, requests } = pod(() => ({ status: 200, body: secretBody({}) }));

    await inClusterSecretApi(REF, deps).probe();

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'PATCH', headers: { 'content-type': 'application/merge-patch+json' } });
    expect(requests[0]?.url).toMatch(/\/secrets\/mihari-collector-cloudmap-agent-key\?dryRun=All$/);
    // A change of `data`, as the real write is: an empty patch would pass on a Secret that takes none.
    expect(Object.keys((JSON.parse(requests[0]?.body ?? '{}') as { data?: Record<string, string> }).data ?? {})).toHaveLength(1);
    expect(requests[0]?.body).not.toContain('seed');
    await expect(inClusterSecretApi(REF, pod(() => ({ status: 403 })).deps).probe()).rejects.toMatchObject({ code: E_KEY_SECRET_FORBIDDEN });
  });

  it('says a Secret marked immutable cannot keep a key, on the dry run and on the write', async () => {
    const immutable = inClusterSecretApi(REF, pod(() => ({ status: 422, body: `invalid ${b64(SEED)}` })).deps);

    const probed = await immutable.probe().catch((error: unknown) => error);
    expect(probed).toMatchObject({ code: E_KEY_SECRET_IMMUTABLE });
    expect(String(probed)).toMatch(/immutable/);
    expect(String(probed)).not.toContain(b64(SEED));
    await expect(immutable.patch({ seed: b64(SEED) })).rejects.toMatchObject({ code: E_KEY_SECRET_IMMUTABLE });
  });

  it('never quotes an answer it cannot read: the body of a Secret holds the key', async () => {
    const { deps } = pod(() => ({ status: 200, body: `<html>${b64(SEED)}` }));

    const failure = await inClusterSecretApi(REF, deps)
      .get()
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: E_KEY_SECRET_UNAVAILABLE });
    expect(String(failure)).not.toContain('<html');
    expect(String(failure)).not.toContain(b64(SEED));
  });

  it('refuses a Secret without a version: a write tied to no version would replace another agent\'s key', async () => {
    const { deps } = pod(() => ({ status: 200, body: JSON.stringify({ kind: 'Secret', data: {} }) }));

    await expect(inClusterSecretApi(REF, deps).get()).rejects.toMatchObject({ code: E_KEY_SECRET_UNAVAILABLE });
  });

  it('reports a server error and a failed connection by what happened, without the answer', async () => {
    const failing = inClusterSecretApi(REF, pod(() => ({ status: 503, body: `busy ${b64(SEED)}` })).deps);
    const serverError = await failing.patch({ seed: b64(SEED) }).catch((error: unknown) => error);
    expect(serverError).toMatchObject({ code: E_KEY_SECRET_UNAVAILABLE });
    expect(String(serverError)).toMatch(/HTTP 503/);
    expect(String(serverError)).not.toContain(b64(SEED));

    const unreachable: InClusterDeps = {
      ...pod(() => ({ status: 200 })).deps,
      request: async () => {
        throw new Error('no answer within 10000 ms');
      },
    };
    await expect(inClusterSecretApi(REF, unreachable).get()).rejects.toMatchObject({ code: E_KEY_SECRET_UNAVAILABLE });
  });

  it('says the Secret is missing when the write finds none', async () => {
    const { deps } = pod(() => ({ status: 404 }));

    await expect(inClusterSecretApi(REF, deps).patch({ seed: b64(SEED) }, '41')).rejects.toThrow(/does not exist/);
  });

  it('says the pod has no service account token rather than failing on a file', async () => {
    const tokenless: InClusterDeps = {
      ...pod(() => ({ status: 200 })).deps,
      readFile: async (path) => {
        throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      },
    };

    const failure = await inClusterSecretApi(REF, tokenless)
      .get()
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: E_KEY_SECRET_NO_TOKEN, exitCode: EXIT_AUTH });
    expect(String(failure)).toMatch(/service account could not be read \(.*\/token\)/);
  });

  it('brackets an IPv6 API server address', async () => {
    const { deps, requests } = pod(() => ({ status: 404 }), { KUBERNETES_SERVICE_HOST: 'fd00::1' });

    await inClusterSecretApi(REF, deps).get();

    expect(requests[0]?.url).toMatch(/^https:\/\/\[fd00::1\]:443\//);
  });
});

describe('secretStoreFromEnvironment', () => {
  it('is nothing when no Secret is named: the key file stays the store', async () => {
    expect(await secretStoreFromEnvironment(pod(() => ({ status: 404 })).deps)).toBeUndefined();
  });

  it('is the named Secret, in the namespace the chart hands over', async () => {
    const { deps } = pod(() => ({ status: 404 }), { [KEY_SECRET_ENV]: REF.name, POD_NAMESPACE: 'mihari' });

    expect((await secretStoreFromEnvironment(deps))?.describe).toBe('Secret mihari/mihari-collector-cloudmap-agent-key');
  });

  it('falls back to the namespace the pod is mounted with', async () => {
    const { deps } = pod(() => ({ status: 404 }), { [KEY_SECRET_ENV]: REF.name });

    expect((await secretStoreFromEnvironment(deps))?.describe).toBe('Secret from-the-mount/mihari-collector-cloudmap-agent-key');
  });

  it('says the pod has no service account mounted when the namespace cannot be read either', async () => {
    const deps: InClusterDeps = {
      ...pod(() => ({ status: 404 }), { [KEY_SECRET_ENV]: REF.name }).deps,
      readFile: async (path) => {
        throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      },
    };

    await expect(secretStoreFromEnvironment(deps)).rejects.toMatchObject({ code: E_KEY_SECRET_NO_TOKEN, exitCode: EXIT_AUTH });
  });

  it('refuses a Secret named outside a pod, where there is no API server to ask', async () => {
    const deps: InClusterDeps = { ...pod(() => ({ status: 404 })).deps, env: { [KEY_SECRET_ENV]: REF.name } };

    await expect(secretStoreFromEnvironment(deps)).rejects.toThrow(/not running in a pod/);
  });
});
