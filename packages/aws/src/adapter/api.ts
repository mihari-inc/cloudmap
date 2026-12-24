// SPDX-License-Identifier: MIT

/**
 * `createAwsApi` — the adapter that binds the {@link AwsApi} port to the real
 * `@aws-sdk/client-*` commands.
 *
 * It is the only file in the package that turns an {@link AwsCall} into a
 * request. Three rules make that boundary worth having:
 *
 * 1. **Nothing outside the catalogue can be issued.** `send` looks the operation
 *    up in `api/operations.ts` and refuses an unknown name before a client is
 *    even built, which is what makes `policy-coverage.test.ts` binding at run
 *    time rather than only in the table.
 * 2. **No credential can be passed in.** `assertNoStaticCredentials` rejects the
 *    options object outright if it carries `accessKeyId`, `credentials`, an
 *    inline `externalId` or any of their relatives; what is left is the ambient
 *    chain plus, at most, a role ARN and a *source* for its ExternalId.
 * 3. **Failures are handed over untouched.** The SDK's errors already carry the
 *    `name` and `$metadata.httpStatusCode` that `runtime/coverage.ts` classifies,
 *    so `send` never wraps, retries or swallows one: retrying is
 *    `runtime/backoff.ts`'s job and classifying is `coverage.ts`'s.
 */
import { CloudmapError } from '@mihari/cloudmap';

import { GLOBAL_REGION, operation } from '../api/operations.js';
import type { AwsApi, AwsCall, AwsResponse } from '../api/operations.js';
import { assertNoStaticCredentials, credentialPlan } from '../credentials.js';
import type { ExternalIdReaders, ExternalIdSource, RoleHop } from '../credentials.js';
import { E_AWS_UNKNOWN_OPERATION } from '../runtime/paginate.js';
import { createClientPool, issueCommand } from './clients.js';
import type { ClientPool } from './clients.js';
import { DEFAULT_CREDENTIAL_FACTORIES, buildCredentialProvider, defaultExternalIdReaders, resolveExternalId } from './credentials.js';
import type { CredentialFactories } from './credentials.js';

/**
 * Region the `global` services are addressed in.
 *
 * IAM, CloudFront, Route 53 and `sts:GetCallerIdentity` resolve to a partition
 * endpoint whatever this says, but a client still needs a region to sign with,
 * and `us-east-1` is the commercial partition's. A run in `aws-cn` or
 * `aws-us-gov` passes {@link AwsApiOptions.globalRegion}.
 */
export const DEFAULT_GLOBAL_REGION = 'us-east-1';

/** Raised when an option that must name a source carries something else. */
export const E_AWS_ADAPTER_OPTION = 'E_AWS_ADAPTER_OPTION';

/**
 * Options of {@link createAwsApi}.
 *
 * There is no credential member and there never will be: `credentials.ts` lists
 * the names a key could arrive under and refuses all of them. Unknown members
 * (`scope`, `regions` — what the CLI hands the same object) are accepted and
 * ignored, so the adapter and the scan can take one descriptor between them.
 */
export interface AwsApiOptions {
  /** `--role-arn`: the role to assume on top of the ambient chain. */
  readonly roleArn?: string | undefined;
  /** Where the AssumeRole ExternalId is read from. The *source*, never the value. */
  readonly externalIdSource?: ExternalIdSource | undefined;
  /** `RoleSessionName` of the hop; the CLI passes its agent id. */
  readonly sessionName?: string | undefined;
  /** Region the `global` services are addressed in; defaults to {@link DEFAULT_GLOBAL_REGION}. */
  readonly globalRegion?: string | undefined;
  /** Anything else the caller passes is ignored, not refused. */
  readonly [key: string]: unknown;
}

/** Seams the tests inject; production uses the defaults for both. */
export interface AwsApiDeps {
  /** The SDK credential factories. */
  readonly credentials?: CredentialFactories | undefined;
  /** Where the ExternalId is read from. */
  readonly readers?: ExternalIdReaders | undefined;
}

/** The {@link AwsApi} this adapter returns, plus the handles a process needs. */
export interface AwsApiAdapter extends AwsApi {
  /** How many SDK clients are currently open. */
  openClients(): number;
  /** Destroys every client. The adapter is not usable afterwards. */
  close(): void;
}

/** What {@link simulatePrincipalPolicy} needs from an adapter it was handed. */
export interface AdapterInternals {
  readonly pool: ClientPool;
  readonly globalRegion: string;
}

const registry = new WeakMap<object, AdapterInternals>();

/** The internals of an adapter this package built, or `undefined` for anything else. */
export const adapterInternals = (api: unknown): AdapterInternals | undefined =>
  typeof api === 'object' && api !== null ? registry.get(api) : undefined;

const EXTERNAL_ID_KINDS: ReadonlySet<string> = new Set(['env', 'file', 'stdin']);

/** Validates the descriptor at the boundary: it crosses a package edge as plain JSON. */
const externalIdSourceOf = (value: unknown): ExternalIdSource | undefined => {
  if (value === undefined) return undefined;
  const kind = typeof value === 'object' && value !== null ? (value as { kind?: unknown }).kind : undefined;
  if (typeof kind !== 'string' || !EXTERNAL_ID_KINDS.has(kind)) {
    throw new CloudmapError(
      E_AWS_ADAPTER_OPTION,
      'externalIdSource must be { kind: "env" | "file" | "stdin" }; the ExternalId itself is read by this package and is never passed in',
    );
  }
  if (kind !== 'file') return { kind: kind === 'env' ? 'env' : 'stdin' };
  const path = (value as { path?: unknown }).path;
  if (typeof path !== 'string' || path === '') {
    throw new CloudmapError(E_AWS_ADAPTER_OPTION, 'externalIdSource { kind: "file" } needs a path');
  }
  return { kind: 'file', path };
};

const roleHopOf = (options: AwsApiOptions): RoleHop | undefined => {
  const roleArn = options.roleArn;
  if (typeof roleArn !== 'string' || roleArn === '') return undefined;
  const externalId = externalIdSourceOf(options.externalIdSource);
  const sessionName = options.sessionName;
  return {
    roleArn,
    ...(externalId === undefined ? {} : { externalId }),
    ...(typeof sessionName === 'string' && sessionName !== '' ? { sessionName } : {}),
  };
};

const globalRegionOf = (options: AwsApiOptions): string => {
  const region = options.globalRegion;
  return typeof region === 'string' && region !== '' ? region : DEFAULT_GLOBAL_REGION;
};

/**
 * Runs one enumerated request.
 *
 * @throws {@link CloudmapError} `E_AWS_UNKNOWN_OPERATION` when the catalogue has
 *   no such operation — before any client is built, so an un-enumerated call
 *   cannot even open a connection.
 */
const sendCall = async (internals: AdapterInternals, call: AwsCall): Promise<AwsResponse> => {
  const spec = operation(call.operation);
  if (spec === undefined) {
    throw new CloudmapError(
      E_AWS_UNKNOWN_OPERATION,
      `${call.operation} is not in the AWS operation catalogue; add it to src/api/operations*.ts together with its IAM action`,
    );
  }
  const region = call.region === GLOBAL_REGION ? internals.globalRegion : call.region;
  return await issueCommand(internals.pool, spec.client, spec.command, region, call.input);
};

/**
 * Builds the SDK-backed {@link AwsApi}.
 *
 * @param options - the role hop and the global region; see {@link AwsApiOptions}.
 *   Credentials are refused, not accepted: the chain is the process's own.
 * @param deps - test seams; production leaves them out.
 * @returns the adapter. `close()` releases the SDK clients it opened.
 * @throws {@link CloudmapError} `E_AWS_STATIC_CREDENTIALS` when the options carry
 *   a key, `E_AWS_EXTERNAL_ID_SOURCE` when an explicitly chosen ExternalId source
 *   is empty, `E_AWS_ADAPTER_OPTION` for a malformed source descriptor.
 */
export const createAwsApi = async (options: AwsApiOptions = {}, deps: AwsApiDeps = {}): Promise<AwsApiAdapter> => {
  assertNoStaticCredentials(options);
  const plan = credentialPlan(roleHopOf(options));
  const externalId = await resolveExternalId(plan, deps.readers ?? defaultExternalIdReaders());
  const credentials = buildCredentialProvider(plan, externalId, deps.credentials ?? DEFAULT_CREDENTIAL_FACTORIES);
  const internals: AdapterInternals = Object.freeze({ pool: createClientPool(credentials), globalRegion: globalRegionOf(options) });

  const adapter: AwsApiAdapter = Object.freeze({
    send: async (call: AwsCall): Promise<AwsResponse> => await sendCall(internals, call),
    openClients: (): number => internals.pool.size(),
    close: (): void => {
      internals.pool.close();
    },
  });
  registry.set(adapter, internals);
  return adapter;
};
