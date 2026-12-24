// SPDX-License-Identifier: MIT

/**
 * The Secret that keeps the agent's key, as the pod reaches it: the API server
 * of its own cluster, with the token and the certificate authority every pod is
 * mounted with.
 *
 * WHY NO CLIENT LIBRARY. The CLI depends on no Kubernetes client: the provider
 * package does, and it is optional and read-only by construction. What is
 * needed here is three calls on one object. `node:https` does that, and the
 * agent's key never passes through a discovery client.
 *
 * WHAT IS NEVER PRINTED. The token, and the body of any answer — readable or
 * not, since the body of a Secret holds the key: a refusal is reported by its
 * status alone, an answer that cannot be read by the fact alone.
 */
import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';

import { CliError, authError } from '../errors.js';
import type { KeypairStore } from './keypair-store.js';
import { E_KEY_SECRET_UNAVAILABLE, missingSecret, secretKeypairStore, secretLabel, wait } from './secret-keypair-store.js';
import type { Pause, SecretApi, SecretRef, SecretState } from './secret-keypair-store.js';

/** Environment variable naming the Secret the key is kept in. */
export const KEY_SECRET_ENV = 'CLOUDMAP_KEY_SECRET';
/** Variables naming the Secret's namespace, in the order they are read. */
export const KEY_SECRET_NAMESPACE_ENVS: readonly string[] = Object.freeze(['CLOUDMAP_NAMESPACE', 'POD_NAMESPACE']);

/** What every pod is mounted with. */
const SERVICE_ACCOUNT_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';
export const IN_CLUSTER_TOKEN_PATH = `${SERVICE_ACCOUNT_DIR}/token`;
export const IN_CLUSTER_CA_PATH = `${SERVICE_ACCOUNT_DIR}/ca.crt`;
export const IN_CLUSTER_NAMESPACE_PATH = `${SERVICE_ACCOUNT_DIR}/namespace`;

/** The API server refused the read or the write. */
export const E_KEY_SECRET_FORBIDDEN = 'E_KEY_SECRET_FORBIDDEN';
/** `$CLOUDMAP_KEY_SECRET` is set outside a pod. */
export const E_KEY_SECRET_NOT_IN_POD = 'E_KEY_SECRET_NOT_IN_POD';
/** The pod is not mounted with a service account token. */
export const E_KEY_SECRET_NO_TOKEN = 'E_KEY_SECRET_NO_TOKEN';
/** The Secret takes no change: it is marked immutable. */
export const E_KEY_SECRET_IMMUTABLE = 'E_KEY_SECRET_IMMUTABLE';

/**
 * The entry a dry run pretends to add. A dry run must be a change of `data`,
 * as the real write is: an empty patch passes on a Secret marked immutable,
 * which then refuses the key. Nothing is persisted, so the entry never exists.
 */
const PROBE_ENTRY = 'cloudmap-write-probe';

/** How long the API server is given to answer. */
const REQUEST_TIMEOUT_MS = 10_000;

/** One call to the API server. */
export interface SecretRequest {
  readonly method: 'GET' | 'PATCH';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The certificate authority the API server's certificate is checked against. */
  readonly ca: string;
  readonly body?: string;
}

/** What the in-cluster API reads, injected so it is testable without a cluster. */
export interface InClusterDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readFile: (path: string) => Promise<string>;
  readonly request: (request: SecretRequest) => Promise<{ readonly status: number; readonly body: string }>;
  readonly pause: Pause;
}

/**
 * One HTTPS call, trusting `request.ca` and nothing else. A redirect is an
 * answer, not followed: the token goes to the address it was given only.
 *
 * @param request - what to ask, and the authority the server must be signed by.
 * @param timeoutMs - how long the server is given to answer.
 * @returns the status and the body.
 */
export const sendToApiServer = async (
  request: SecretRequest,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<{ readonly status: number; readonly body: string }> =>
  await new Promise((resolve, reject) => {
    const call = httpsRequest(
      request.url,
      { method: request.method, headers: request.headers, ca: request.ca, timeout: timeoutMs },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', reject);
      },
    );
    call.on('timeout', () => call.destroy(new Error(`no answer within ${String(timeoutMs)} ms`)));
    call.on('error', reject);
    call.end(request.body);
  });

/** The process environment, the file system and `node:https`. */
export const nodeInClusterDeps = (): InClusterDeps => ({
  env: process.env,
  readFile: async (path: string) => await readFile(path, 'utf8'),
  request: sendToApiServer,
  pause: wait,
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * One of the files a pod's service account is mounted as.
 *
 * @throws CliError with exit code 4 when it cannot be read; the file system's own message is not repeated.
 */
const mounted = async (deps: InClusterDeps, path: string): Promise<string> => {
  try {
    return await deps.readFile(path);
  } catch {
    throw authError(
      E_KEY_SECRET_NO_TOKEN,
      `the pod's service account could not be read (${path}): the agent needs its token, certificate authority and namespace mounted to keep its key in a Secret`,
    );
  }
};

const MERGE_PATCH: Readonly<Record<string, string>> = Object.freeze({ 'content-type': 'application/merge-patch+json' });

const parsedOrUndefined = (body: string): unknown => {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    // The parser's own message quotes the text it could not read.
    return undefined;
  }
};

/**
 * A Secret out of the API server's answer.
 *
 * @throws CliError when the answer is not a versioned object. Never with its text: it may hold the key.
 */
const stateOf = (ref: SecretRef, body: string): SecretState => {
  const parsed = parsedOrUndefined(body);
  const metadata = isRecord(parsed) && isRecord(parsed['metadata']) ? parsed['metadata'] : {};
  const data = isRecord(parsed) && isRecord(parsed['data']) ? parsed['data'] : {};
  const version = metadata['resourceVersion'];
  // Without a version the first write could not be tied to what was read, and
  // would replace a key another agent stored in between.
  if (typeof version !== 'string' || version === '') {
    throw new CliError(E_KEY_SECRET_UNAVAILABLE, `the API server's answer about the ${secretLabel(ref)} could not be read as a Secret`);
  }
  return {
    resourceVersion: version,
    data: Object.fromEntries(Object.entries(data).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  };
};

/**
 * The API server of the cluster the pod runs in, for one Secret.
 *
 * @param ref - the Secret.
 * @param deps - the environment, the mounted files and the transport.
 * @returns the two calls; the token is read again for each, since a pod's token is rotated.
 */
export const inClusterSecretApi = (ref: SecretRef, deps: InClusterDeps = nodeInClusterDeps()): SecretApi => {
  const host = deps.env['KUBERNETES_SERVICE_HOST'] ?? '';
  const port = deps.env['KUBERNETES_SERVICE_PORT'] ?? '443';
  const authority = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
  const url = `https://${authority}/api/v1/namespaces/${encodeURIComponent(ref.namespace)}/secrets/${encodeURIComponent(ref.name)}`;

  const call = async (method: SecretRequest['method'], extra: Readonly<Record<string, string>>, body?: string, query = '') => {
    const token = (await mounted(deps, IN_CLUSTER_TOKEN_PATH)).trim();
    const ca = await mounted(deps, IN_CLUSTER_CA_PATH);
    try {
      return await deps.request({
        method,
        url: `${url}${query}`,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...extra },
        ca,
        ...(body === undefined ? {} : { body }),
      });
    } catch (error) {
      throw new CliError(E_KEY_SECRET_UNAVAILABLE, `the API server could not be asked for the ${secretLabel(ref)}: ${error instanceof Error ? error.message : 'request failed'}`);
    }
  };

  /** A status that is neither success nor one the caller handles. Never the body: it may echo the request. */
  const refusal = (action: string, status: number): CliError => {
    if (status === 401 || status === 403) {
      return authError(
        E_KEY_SECRET_FORBIDDEN,
        `not allowed to ${action} the ${secretLabel(ref)} (HTTP ${String(status)}): the agent needs get and patch on that one Secret, which the chart's Role grants`,
      );
    }
    // What the API server answers to a change of a Secret marked `immutable`.
    if (status === 422) {
      return new CliError(
        E_KEY_SECRET_IMMUTABLE,
        `the API server would not change the ${secretLabel(ref)} (HTTP 422): a Secret marked immutable cannot keep a key`,
      );
    }
    return new CliError(E_KEY_SECRET_UNAVAILABLE, `the API server answered HTTP ${String(status)} to the ${action} of the ${secretLabel(ref)}`);
  };

  return {
    get: async () => {
      const answer = await call('GET', {});
      if (answer.status === 404) return undefined;
      if (answer.status !== 200) throw refusal('read', answer.status);
      return stateOf(ref, answer.body);
    },
    patch: async (data, resourceVersion) => {
      const patch = { ...(resourceVersion === undefined ? {} : { metadata: { resourceVersion } }), data };
      const answer = await call('PATCH', MERGE_PATCH, JSON.stringify(patch));
      if (answer.status === 409) return false;
      if (answer.status === 404) throw missingSecret(ref);
      if (answer.status !== 200) throw refusal('write', answer.status);
      return true;
    },
    probe: async () => {
      // Not persisted: the API server authorizes and validates it as it would the real write.
      const answer = await call('PATCH', MERGE_PATCH, JSON.stringify({ data: { [PROBE_ENTRY]: '' } }), '?dryRun=All');
      if (answer.status === 404) throw missingSecret(ref);
      if (answer.status !== 200) throw refusal('write', answer.status);
    },
  };
};

/**
 * The store `$CLOUDMAP_KEY_SECRET` asks for.
 *
 * @param deps - the environment and the mounted files.
 * @returns the Secret's store, or `undefined` when no Secret is named.
 * @throws CliError with exit code 4 when a Secret is named outside a pod.
 */
export const secretStoreFromEnvironment = async (deps: InClusterDeps = nodeInClusterDeps()): Promise<KeypairStore | undefined> => {
  const name = (deps.env[KEY_SECRET_ENV] ?? '').trim();
  if (name === '') return undefined;
  if ((deps.env['KUBERNETES_SERVICE_HOST'] ?? '') === '') {
    throw authError(
      E_KEY_SECRET_NOT_IN_POD,
      `${KEY_SECRET_ENV} names a Secret to keep the key in, but this process is not running in a pod: there is no API server to ask`,
    );
  }
  const fromEnvironment = KEY_SECRET_NAMESPACE_ENVS.map((variable) => (deps.env[variable] ?? '').trim()).find((value) => value !== '');
  const namespace = fromEnvironment ?? (await mounted(deps, IN_CLUSTER_NAMESPACE_PATH)).trim();
  const ref = { namespace, name };
  return secretKeypairStore(ref, inClusterSecretApi(ref, deps), deps.pause);
};
