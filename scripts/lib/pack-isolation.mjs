// SPDX-License-Identifier: MIT
/**
 * Packaging isolation policy, shared by `pack-smoke.mjs` and its unit tests.
 *
 * Most provider packages depend on the real cloud SDK, so a consumer that
 * installs them is *expected* to end up with `@aws-sdk` or `@kubernetes` on
 * disk. The isolation promise is therefore per consumer, not global: whoever
 * installs only the core, or only the CLI, must get neither SDK — that is what
 * keeps `@mihari/cloudmap` usable in a browser bundle and the CLI usable for
 * IaC-only work (03-ARCHITECTURE.md §10, §11).
 */

/** Scopes a consumer that installed no provider package must never end up with. */
export const CLOUD_SDK_SCOPES = Object.freeze(['@aws-sdk', '@azure', '@google-cloud', '@kubernetes']);

/** Vendor artwork is an optional peer everywhere: no consumer may pull it implicitly. */
export const VENDOR_ARTWORK_SCOPES = Object.freeze(['@aws-icons']);

/**
 * The provider packages, optional peers of the CLI.
 *
 * Kept in step with the workspace by `checks.test.ts`, which derives the same
 * list from `packages/*` and fails when the two disagree: `@mihari/cloudmap-gcp`
 * shipped while this literal still named three packages, so no test asserted a
 * CLI-only or core-only install was free of it the way it did for the others.
 */
export const PROVIDER_PACKAGES = Object.freeze([
  '@mihari/cloudmap-aws',
  '@mihari/cloudmap-azure',
  '@mihari/cloudmap-gcp',
  '@mihari/cloudmap-k8s',
]);

/** Packages that bring no cloud SDK: the Azure provider calls the Resource Graph over plain HTTP. */
export const SDK_FREE_PACKAGES = Object.freeze(['@mihari/cloudmap', '@mihari/cloudmap-azure', '@mihari/cloudmap-cli']);

/** Packages a CLI-only consumer must not end up with. */
export const CLI_ONLY_FORBIDDEN_PACKAGES = Object.freeze([
  ...VENDOR_ARTWORK_SCOPES,
  ...CLOUD_SDK_SCOPES,
  ...PROVIDER_PACKAGES,
]);

/** Packages a core-only consumer must not end up with. */
export const CORE_ONLY_FORBIDDEN_PACKAGES = Object.freeze([
  ...VENDOR_ARTWORK_SCOPES,
  ...CLOUD_SDK_SCOPES,
  ...PROVIDER_PACKAGES,
]);

/**
 * @typedef {object} ConsumerIsolationPolicy
 * @property {string} id
 * @property {readonly string[]} installs packages the scratch consumer declares
 * @property {readonly string[]} forbids packages that must be absent afterwards
 * @property {string} why the promise the policy encodes, quoted in failures
 */

/** @type {readonly ConsumerIsolationPolicy[]} */
export const CONSUMER_ISOLATION_POLICIES = Object.freeze([
  Object.freeze({
    id: 'core-only',
    installs: Object.freeze(['@mihari/cloudmap']),
    forbids: CORE_ONLY_FORBIDDEN_PACKAGES,
    why: 'the core engine is SDK-free and must stay bundleable for the browser',
  }),
  Object.freeze({
    id: 'cli-only',
    installs: Object.freeze(['@mihari/cloudmap-cli']),
    forbids: CLI_ONLY_FORBIDDEN_PACKAGES,
    why: 'the providers are optional peers, so IaC-only use pulls no cloud SDK',
  }),
  Object.freeze({
    id: 'everything',
    installs: Object.freeze([
      '@mihari/cloudmap',
      ...PROVIDER_PACKAGES,
      '@mihari/cloudmap-cli',
    ]),
    // The SDKs are legitimate here: the providers depend on them.
    forbids: VENDOR_ARTWORK_SCOPES,
    why: 'vendor artwork stays an optional peer even when every package is installed',
  }),
]);

/** Dependency fields a published manifest can pull a package through. */
const DEPENDENCY_FIELDS = Object.freeze([
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
]);

/**
 * Names the cloud SDK packages installing a manifest brings along, whatever
 * field declares them. An optional peer is left out: the consumer installs it
 * or goes without, the package never brings it.
 * @param {Record<string, unknown>} manifest
 * @returns {readonly string[]} sorted, deduplicated package names
 */
export const declaredCloudDependencies = (manifest) => {
  const peersMeta = /** @type {Record<string, { readonly optional?: boolean } | undefined>} */ (manifest['peerDependenciesMeta'] ?? {});
  const names = DEPENDENCY_FIELDS.flatMap((field) => {
    const value = manifest[field];
    if (value === null || typeof value !== 'object') return [];
    return Object.keys(value).filter((name) => field !== 'peerDependencies' || peersMeta[name]?.optional !== true);
  });
  const cloud = names.filter((name) => CLOUD_SDK_SCOPES.some((scope) => name.startsWith(`${scope}/`)));
  return Object.freeze([...new Set(cloud)].sort());
};

/**
 * Filters a forbidden list down to what an installed tree actually contains.
 * @param {readonly string[]} forbidden
 * @param {(name: string) => boolean} isInstalled
 * @returns {readonly string[]}
 */
export const forbiddenPresent = (forbidden, isInstalled) => Object.freeze(forbidden.filter(isInstalled));
