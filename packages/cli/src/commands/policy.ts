// SPDX-License-Identifier: MIT

/**
 * `cloudmap policy <provider>` — prints the least-privilege read policy the
 * engine ships as data (`@mihari/cloudmap/policy`), so it works with no provider
 * package installed. The document goes to stdout verbatim; the caveats an
 * operator must read go to stderr, so `cloudmap policy aws > policy.json` still
 * produces exactly the engine's text.
 *
 * `--format` picks the serialisation. Each provider's own format is the default
 * and is the shipped text verbatim; one it is not written in is refused, naming
 * the one to ask for.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { AWS_ENV_REVEALING_ACTIONS, POLICY_PROVIDERS, k8sRbacDocuments, policies } from '@mihari/cloudmap/policy';
import type { PolicyProvider } from '@mihari/cloudmap/policy';

import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { EXIT_OK } from '../usage.js';

/** Requested provider is not one the engine ships a policy for. */
export const E_POLICY_PROVIDER_UNKNOWN = 'E_POLICY_PROVIDER_UNKNOWN';
/** `--format` is not one of the documented serialisations. */
export const E_POLICY_FORMAT = 'E_POLICY_FORMAT';
/** The serialisation is documented, but not for this provider. */
export const E_POLICY_FORMAT_NOT_AVAILABLE = 'E_POLICY_FORMAT_NOT_AVAILABLE';

/** Documented serialisations of a printed policy. */
export const POLICY_FORMATS: readonly string[] = Object.freeze(['json', 'yaml']);

/** Serialisation each provider's shipped text already is. */
export const NATIVE_FORMAT: Readonly<Record<PolicyProvider, string>> = Object.freeze({ aws: 'json', azure: 'json', gcp: 'yaml', k8s: 'yaml' });

const meta = {
  name: 'policy',
  description: 'Print the least-privilege read policy of a provider (aws, azure, gcp, k8s)',
};

const args = {
  provider: {
    type: 'positional',
    description: `Provider to print the policy of (${POLICY_PROVIDERS.join(', ')})`,
    valueHint: POLICY_PROVIDERS.join('|'),
  },
  format: {
    type: 'string',
    description: `Serialisation (${POLICY_FORMATS.join('|')}); each provider's own format by default`,
  },
} satisfies ArgsDef;

const isProvider = (value: string): value is PolicyProvider =>
  (POLICY_PROVIDERS as readonly string[]).includes(value);

/** Operator caveats printed on stderr, never inside the document. */
const caveats = (provider: PolicyProvider, io: CliIo): void => {
  if (provider === 'azure') {
    note(io, 'This is the built-in Reader role; assign it, do not recreate it as a custom role.');
    note(io, 'The scope of the assignment is what limits the blast radius: management group, subscription, or one resource group.');
    note(io, 'Reader grants no dataActions, so no blob, table row or Key Vault secret value is readable with it.');
    return;
  }
  if (provider === 'gcp') {
    note(io, 'Grant both roles on the organization (or folder) you discover; roles/browser is what gives the tree its names.');
    note(io, 'Never grant roles/viewer instead: it reads object metadata, table data and log entries across the whole scope.');
    return;
  }
  if (provider !== 'aws') {
    note(io, 'Read-only RBAC. The Secret rule is pinned by resourceNames to the agent key Secret.');
    return;
  }
  note(io, 'Attach this policy as a customer-managed policy; never use AWS ReadOnlyAccess instead.');
  note(io, `These actions can reveal plaintext environment variables: ${AWS_ENV_REVEALING_ACTIONS.join(', ')}.`);
  note(io, 'The CloudmapOptInRegionsOptional statement is optional; remove it if you use no opt-in region.');
};

/**
 * The policy text in `format`.
 *
 * @throws CliError when the provider's policy is not written in that format,
 * naming the one to ask for.
 */
export const policyText = (provider: PolicyProvider, format: string): string => {
  if (format === NATIVE_FORMAT[provider]) return policies[provider].text;
  // The K8s RBAC is parsed by the engine, so its JSON form costs nothing.
  if (provider === 'k8s' && format === 'json') return `${JSON.stringify(k8sRbacDocuments(), null, 2)}\n`;
  throw new CliError(
    E_POLICY_FORMAT_NOT_AVAILABLE,
    `this build writes the ${provider} policy as ${NATIVE_FORMAT[provider]}${provider === 'k8s' ? ' or json' : ''}, not as "${format}"`,
  );
};

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const requested = parsed.provider ?? '';
  if (!isProvider(requested)) {
    throw new CliError(
      E_POLICY_PROVIDER_UNKNOWN,
      `no policy for provider "${requested}" in this build; available: ${POLICY_PROVIDERS.join(', ')}`,
    );
  }
  const format = parsed.format ?? NATIVE_FORMAT[requested];
  if (!POLICY_FORMATS.includes(format)) {
    throw new CliError(E_POLICY_FORMAT, `unknown --format "${format}"; use ${POLICY_FORMATS.join(', ')}`);
  }
  io.write(policyText(requested, format));
  caveats(requested, io);
  return await Promise.resolve(EXIT_OK);
};

/** The `policy` command. */
export const command: CliCommand = { meta, args, execute };
