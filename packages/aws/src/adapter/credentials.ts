// SPDX-License-Identifier: MIT

/**
 * How the adapter obtains credentials — and the one shape it refuses to have.
 *
 * The base is always {@link https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html | the ambient chain}
 * of the process: `fromNodeProviderChain()` is handed to every client, so the
 * credentials come from the container role (ECS task role, EKS Pod Identity),
 * the web identity token (IRSA), the EC2 instance profile over IMDSv2, or the
 * shared config file — in the SDK's own order, decided by the environment the
 * agent was deployed into and never by an argument.
 *
 * The single deviation 03-ARCHITECTURE.md §3 allows is one `sts:AssumeRole` hop,
 * built here with `fromTemporaryCredentials` whose `masterCredentials` are that
 * same ambient chain. Its ExternalId is a secret, so it arrives as a *source*
 * (`credentials.ts` `ExternalIdSource`) and is read here through
 * {@link readExternalId}; there is no parameter anywhere that takes the value
 * inline, which is what keeps it out of `argv` and the shell history.
 *
 * Every function is pure with respect to its inputs, and the SDK factories are
 * injectable so the tests assert the wiring without resolving a credential.
 */
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

import { fromNodeProviderChain, fromTemporaryCredentials } from '@aws-sdk/credential-providers';

import { EXTERNAL_ID_ENV, readExternalId } from '../credentials.js';
import type { CredentialPlan, ExternalIdReaders } from '../credentials.js';

/** A credential provider function, as the SDK's own factories return one. */
export type CredentialProvider = ReturnType<typeof fromNodeProviderChain>;

/** The `fromTemporaryCredentials` options the role hop builds. */
export type TemporaryCredentialOptions = Parameters<typeof fromTemporaryCredentials>[0];

/** `RoleSessionName` when the caller named none; the CLI passes its agent id instead. */
export const DEFAULT_SESSION_NAME = 'cloudmap';

/** The two SDK factories the adapter uses; injected in tests, never stubbed in production. */
export interface CredentialFactories {
  /** The ambient chain of the process. */
  readonly ambient: () => CredentialProvider;
  /** The `sts:AssumeRole` hop. */
  readonly temporary: (options: TemporaryCredentialOptions) => CredentialProvider;
}

/** The real SDK factories. */
export const DEFAULT_CREDENTIAL_FACTORIES: CredentialFactories = Object.freeze({
  ambient: () => fromNodeProviderChain(),
  temporary: (options: TemporaryCredentialOptions) => fromTemporaryCredentials(options),
});

/** Reads the ExternalId from the real environment, filesystem and stdin. */
export const defaultExternalIdReaders = (): ExternalIdReaders =>
  Object.freeze({
    env: process.env,
    readFile: async (path: string): Promise<string> => await readFile(path, 'utf8'),
    readStdin: async (): Promise<string> => await text(process.stdin),
  });

/**
 * Resolves the ExternalId of the role hop, if there is one.
 *
 * A source the operator chose explicitly must produce a value: `readExternalId`
 * raises `E_AWS_EXTERNAL_ID_SOURCE` when it does not, because silently assuming
 * a role without the ExternalId its trust policy expects would fail later with a
 * message about permissions rather than about configuration. The implicit
 * default — `$CLOUDMAP_EXTERNAL_ID` — is allowed to be unset: a role in the same
 * organisation legitimately has no ExternalId at all.
 *
 * @param plan - the credential plan; without a role hop nothing is read.
 * @param readers - where the value may come from.
 * @returns the trimmed secret, or `undefined` when the hop needs none.
 * @throws {@link CloudmapError} `E_AWS_EXTERNAL_ID_SOURCE` for an empty explicit source.
 */
export const resolveExternalId = async (plan: CredentialPlan, readers: ExternalIdReaders): Promise<string | undefined> => {
  const role = plan.role;
  if (role === undefined) return undefined;
  if (role.externalId !== undefined) return await readExternalId(role.externalId, readers);
  const ambient = readers.env?.[EXTERNAL_ID_ENV]?.trim() ?? '';
  return ambient === '' ? undefined : ambient;
};

const temporaryOptions = (
  roleArn: string,
  sessionName: string,
  externalId: string | undefined,
  master: CredentialProvider,
): TemporaryCredentialOptions => ({
  masterCredentials: master,
  params: {
    RoleArn: roleArn,
    RoleSessionName: sessionName,
    ...(externalId === undefined ? {} : { ExternalId: externalId }),
  },
});

/**
 * Builds the credential provider every client is constructed with.
 *
 * @param plan - the ambient chain, plus the optional role hop.
 * @param externalId - the resolved ExternalId, or `undefined`.
 * @param factories - the SDK factories; the defaults are the real ones.
 * @returns a provider function. Never a credential value: nothing in this module
 *   can produce an `accessKeyId`, and no caller can supply one.
 */
export const buildCredentialProvider = (
  plan: CredentialPlan,
  externalId: string | undefined,
  factories: CredentialFactories = DEFAULT_CREDENTIAL_FACTORIES,
): CredentialProvider => {
  const ambient = factories.ambient();
  const role = plan.role;
  if (role === undefined) return ambient;
  return factories.temporary(temporaryOptions(role.roleArn, role.sessionName ?? DEFAULT_SESSION_NAME, externalId, ambient));
};
