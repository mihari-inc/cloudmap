// SPDX-License-Identifier: MIT

/**
 * The credential contract.
 *
 * There is no code in this package that builds a credential. The adapter that
 * implements the {@link AwsApi} port constructs SDK clients with no `credentials`
 * option at all, which makes the SDK use the ambient chain of the process it
 * runs in: an EC2 instance profile, IRSA or EKS Pod Identity, an ECS task role,
 * a Lambda execution role, or a local named profile.
 *
 * 03-ARCHITECTURE.md §3 allows exactly one deviation — an optional
 * `sts:AssumeRole` hop — and 05-TECH-DOC.md §10 constrains it: the ExternalId is
 * a secret, so it is read from an environment variable, a file or stdin, and
 * **never** from a command-line value, where it would land in the process table
 * and the shell history. {@link readExternalId} is the only reader, and it
 * refuses an inline value by construction: it has no parameter for one.
 */
import { CloudmapError } from '@mihari/cloudmap';

/** Raised when a caller tries to hand this package a static credential. */
export const E_AWS_STATIC_CREDENTIALS = 'E_AWS_STATIC_CREDENTIALS';

/** Raised when the role hop is asked for without an ExternalId source. */
export const E_AWS_EXTERNAL_ID_SOURCE = 'E_AWS_EXTERNAL_ID_SOURCE';

/** Environment variable the ExternalId may be read from. */
export const EXTERNAL_ID_ENV = 'CLOUDMAP_EXTERNAL_ID';

/** Where an ExternalId may come from; an inline command-line value is deliberately absent. */
export type ExternalIdSource =
  | { readonly kind: 'env' }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'stdin' };

/** The optional role hop; it carries a role ARN and a *source* for the ExternalId, never the value. */
export interface RoleHop {
  readonly roleArn: string;
  readonly externalId?: ExternalIdSource | undefined;
  /** `RoleSessionName`; defaults to `cloudmap-<agent id>` at the adapter. */
  readonly sessionName?: string | undefined;
}

/** Everything the adapter is allowed to know when it builds clients. */
export interface CredentialPlan {
  /** The ambient chain is always the base; there is no alternative. */
  readonly chain: 'ambient';
  readonly role?: RoleHop | undefined;
}

/** Members that would carry a static key; present only so they can be refused. */
const FORBIDDEN_MEMBERS = Object.freeze([
  'accessKeyId',
  'secretAccessKey',
  'sessionToken',
  'credentials',
  'profileCredentials',
  'externalId',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
]);

/**
 * Refuses any attempt to pass a credential through this package's API.
 *
 * @param input - the options object a caller supplied.
 * @throws {@link CloudmapError} `E_AWS_STATIC_CREDENTIALS` naming the member.
 */
export const assertNoStaticCredentials = (input: unknown): void => {
  if (typeof input !== 'object' || input === null) return;
  const offending = FORBIDDEN_MEMBERS.filter((member) => member in (input as Record<string, unknown>));
  if (offending.length === 0) return;
  throw new CloudmapError(
    E_AWS_STATIC_CREDENTIALS,
    `${offending.join(', ')} cannot be passed to @mihari/cloudmap-aws: the provider uses the ambient credential chain of the process (instance profile, IRSA, Pod Identity, ECS task role, Lambda role or a local profile). Set an ExternalId through ${EXTERNAL_ID_ENV}, --external-id-file or --external-id-stdin instead.`,
  );
};

/** How {@link readExternalId} gets at the outside world; injected so tests need no files. */
export interface ExternalIdReaders {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readFile?: (path: string) => Promise<string>;
  readonly readStdin?: () => Promise<string>;
}

/**
 * Reads the ExternalId from the source the operator chose.
 *
 * @param source - the chosen source; there is no inline-value variant.
 * @param readers - the environment, file reader and stdin reader to use.
 * @returns the trimmed secret.
 * @throws {@link CloudmapError} `E_AWS_EXTERNAL_ID_SOURCE` when the source is empty
 *   or the reader is unavailable. The message never contains the value.
 */
export const readExternalId = async (source: ExternalIdSource, readers: ExternalIdReaders = {}): Promise<string> => {
  const value = await readRaw(source, readers);
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') {
    throw new CloudmapError(E_AWS_EXTERNAL_ID_SOURCE, `the ExternalId source (${source.kind}) produced no value`);
  }
  return trimmed;
};

const readRaw = async (source: ExternalIdSource, readers: ExternalIdReaders): Promise<string | undefined> => {
  switch (source.kind) {
    case 'env':
      return readers.env?.[EXTERNAL_ID_ENV];
    case 'file':
      return readers.readFile === undefined ? undefined : readers.readFile(source.path);
    case 'stdin':
      return readers.readStdin === undefined ? undefined : readers.readStdin();
  }
};

/** The ambient sources the SDK chain tries, in the order it tries them. */
export const AMBIENT_SOURCES: readonly string[] = Object.freeze([
  'container credentials (ECS task role, EKS Pod Identity)',
  'web identity token (IRSA)',
  'EC2 instance profile (IMDSv2)',
  'AWS_PROFILE / shared config file',
]);

/**
 * Builds the plan the adapter follows.
 *
 * @param role - the optional role hop.
 * @returns a frozen {@link CredentialPlan}; the chain is always ambient.
 */
export const credentialPlan = (role?: RoleHop): CredentialPlan =>
  Object.freeze({ chain: 'ambient' as const, ...(role === undefined ? {} : { role: Object.freeze({ ...role }) }) });
