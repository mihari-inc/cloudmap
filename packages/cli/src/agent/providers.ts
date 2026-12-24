// SPDX-License-Identifier: MIT

/**
 * Loading the optional provider packages.
 *
 * The four provider packages are optional peers: the CLI is useful with none of
 * them installed (IaC import, validate, diff, render, push), so it must never
 * import them eagerly and must never fail with a module resolution stack trace
 * when one is absent — the answer to "cloudmap discover aws" without the package
 * is one line telling the operator to install it.
 *
 * Everything below the discovery entry points is the provider's own code. What
 * the CLI needs from a package is the **adapter** that binds the provider's port
 * (`KubeSource`, `AwsApi`, `ArgTransport`, `CaiSource`) to a real client; it is
 * looked up by name here so a package that ships without one says which export
 * is missing.
 */
import { pathToFileURL } from 'node:url';

import { CliError } from '../errors.js';

/** The optional provider a command asks for. */
export type ProviderName = 'k8s' | 'aws' | 'azure' | 'gcp';

/** Provider names, in documentation order. */
export const PROVIDER_NAMES: readonly ProviderName[] = Object.freeze(['k8s', 'aws', 'azure', 'gcp'] as const);

/**
 * npm package implementing each provider.
 *
 * One entry per `@mihari/cloudmap-*` package the workspace publishes, and
 * `providers.test.ts` reads that set off disk to make sure the two cannot drift:
 * a provider package that is not named here is a module the product can never
 * reach, however well tested it is.
 */
export const PROVIDER_PACKAGES: Readonly<Record<ProviderName, string>> = Object.freeze({
  k8s: '@mihari/cloudmap-k8s',
  aws: '@mihari/cloudmap-aws',
  azure: '@mihari/cloudmap-azure',
  gcp: '@mihari/cloudmap-gcp',
});

/**
 * Optional export each package may add beside its adapter: the start-up
 * permission probe. `simulatePrincipalPolicy(api, actions, resourceArns?)` on
 * AWS, `selfSubjectRulesReview(source)` on Kubernetes. Absent, the check
 * degrades to a coverage row — or refuses, in the modes 05-TECH-DOC §12 makes
 * it mandatory for.
 *
 * Partial on purpose: Azure Resource Graph and Cloud Asset Inventory expose no
 * "what may this credential do" call that costs one request, so those two
 * providers ship no probe and their self-check degrades to `unavailable`. A
 * fabricated export name here would read as a probe that exists.
 */
export const PROVIDER_PROBES: Readonly<Partial<Record<ProviderName, string>>> = Object.freeze({
  k8s: 'selfSubjectRulesReview',
  aws: 'simulatePrincipalPolicy',
});

/** Adapter export each package must provide for the CLI to reach a live estate. */
export const PROVIDER_ADAPTERS: Readonly<Record<ProviderName, string>> = Object.freeze({
  k8s: 'createKubeSource',
  aws: 'createAwsApi',
  azure: 'createAzureTransport',
  gcp: 'createCaiSource',
});

/** The provider package is not installed. */
export const E_PROVIDER_NOT_INSTALLED = 'E_PROVIDER_NOT_INSTALLED';
/** The provider package is installed but ships no adapter for its port. */
export const E_PROVIDER_ADAPTER_MISSING = 'E_PROVIDER_ADAPTER_MISSING';

/** `true` when `value` names one of the optional providers. */
export const isProviderName = (value: string): value is ProviderName =>
  (PROVIDER_NAMES as readonly string[]).includes(value);

/** A loaded module, before anything is known about its exports. */
export type ProviderModule = Readonly<Record<string, unknown>>;

/** How a module specifier is turned into a module; injected by the tests. */
export type ModuleLoader = (specifier: string) => Promise<unknown>;

const NOT_FOUND_CODES: ReadonlySet<string> = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED']);

const isPath = (specifier: string): boolean => specifier.startsWith('.') || specifier.startsWith('/');

/** Imports a package by name, or a file by path — `--provider-module` takes a path. */
const importModule: ModuleLoader = async (specifier: string): Promise<unknown> =>
  await import(isPath(specifier) ? pathToFileURL(specifier).href : specifier);

const codeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code: unknown }).code === 'string'
    ? (error as { code: string }).code
    : '';

const notInstalled = (name: ProviderName, specifier: string): CliError =>
  new CliError(
    E_PROVIDER_NOT_INSTALLED,
    `${specifier} is not installed. Install it next to the CLI — npm i ${specifier} — or run "cloudmap doctor" to see which optional packages this installation has.`,
  );

/** Options of {@link loadProviderModule}. */
export interface LoadProviderOptions {
  /** Module to load instead of the published package (`--provider-module`). */
  readonly specifier?: string | undefined;
  /** Loader used instead of `import()`. */
  readonly load?: ModuleLoader | undefined;
}

/**
 * Loads a provider package, lazily.
 *
 * @param name - one of {@link PROVIDER_NAMES}.
 * @param options - an explicit module specifier and/or an injected loader.
 * @returns the module's exports.
 * @throws CliError `E_PROVIDER_NOT_INSTALLED` when the package is absent; any
 *   other failure of the package's own code is rethrown untouched.
 */
export const loadProviderModule = async (name: ProviderName, options: LoadProviderOptions = {}): Promise<ProviderModule> => {
  const specifier = options.specifier ?? PROVIDER_PACKAGES[name];
  try {
    return (await (options.load ?? importModule)(specifier)) as ProviderModule;
  } catch (error) {
    if (NOT_FOUND_CODES.has(codeOf(error))) throw notInstalled(name, specifier);
    throw error;
  }
};

/**
 * Reads one function export out of a provider module.
 *
 * @param module - the loaded module.
 * @param exported - the export to read.
 * @param name - the provider, used to name the package in the message.
 * @returns the export, typed as the caller declares it.
 * @throws CliError `E_PROVIDER_ADAPTER_MISSING` when the module has no such function.
 */
export const providerExport = <T>(module: ProviderModule, exported: string, name: ProviderName): T => {
  const value = module[exported];
  if (typeof value !== 'function') {
    throw new CliError(
      E_PROVIDER_ADAPTER_MISSING,
      `${PROVIDER_PACKAGES[name]} exports no ${exported}(): this build cannot reach a live ${name} estate. Pass --provider-module <path> to point at an adapter that exports it.`,
    );
  }
  return value as T;
};
