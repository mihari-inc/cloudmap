// SPDX-License-Identifier: MIT

/**
 * Licence policy of the published packages — the single statement in this
 * repository. `.github/workflows/ci.yml` exports the same allowlist as
 * `CLOUDMAP_LICENSE_ALLOWLIST`; `license-check.mjs` fails when the two drift.
 */

/** Licence of everything written for this repository. */
export const OWN_LICENSE = 'MIT';

/** Licence of the works the derived sources below come from. */
export const DERIVED_LICENSE = 'Apache-2.0';

/**
 * Sources that apply rules taken from an Apache-2.0 work. That licence follows
 * them: they keep its identifier, say on their second line that they were
 * changed, and `NOTICE` attributes the work they come from.
 * @type {readonly string[]}
 */
export const DERIVED_SOURCES = Object.freeze([
  'packages/aws/src/handlers/apigateway.ts',
  'packages/aws/src/handlers/autoscaling.ts',
  'packages/aws/src/handlers/cloudfront.ts',
  'packages/aws/src/handlers/ec2-compute.ts',
  'packages/aws/src/handlers/ec2-network.ts',
  'packages/aws/src/handlers/ecs.ts',
  'packages/aws/src/handlers/eks.ts',
  'packages/aws/src/handlers/elbv2.ts',
  'packages/aws/src/handlers/env-heuristic.ts',
  'packages/aws/src/handlers/lambda.ts',
  'packages/aws/src/handlers/rds.ts',
  'packages/aws/src/handlers/route53.ts',
  'packages/aws/src/relations/resolve.ts',
  'packages/k8s/src/relations.ts',
]);

/**
 * Generated tables of other people's artwork: each row names its own licence, and
 * the header is their conjunction.
 * @type {Readonly<Record<string, string>>}
 */
export const ARTWORK_SOURCES = Object.freeze({
  'packages/cloudmap/src/icons/tier1.generated.ts': 'MIT AND ISC AND Apache-2.0',
});

/**
 * The `license` a workspace package declares: that of its source code. Bundled
 * artwork and data tables are third-party material, listed in the notice files
 * every tarball carries.
 * @param {string} directory package directory name under `packages/`
 * @returns {string}
 */
export const packageLicense = (directory) =>
  DERIVED_SOURCES.some((file) => file.startsWith(`packages/${directory}/`)) ? `${OWN_LICENSE} AND ${DERIVED_LICENSE}` : OWN_LICENSE;

/** SPDX identifiers accepted in the production dependency tree, verbatim. */
export const LICENSE_ALLOWLIST =
  'Apache-2.0;MIT;ISC;BSD-2-Clause;BSD-3-Clause;0BSD;Unlicense;CC0-1.0;(MIT OR CC0-1.0);Python-2.0';

/**
 * @typedef {object} LicenseException
 * @property {string} name npm package name
 * @property {string} version exact pinned version
 * @property {string} spdx licence branch we rely on
 * @property {string} declared licence expression as declared upstream
 */

/**
 * The only copyleft packages allowed, unmodified, at exactly these versions.
 * Bumping either one requires updating THIRD_PARTY_LICENSES.md in the same change.
 * @type {readonly LicenseException[]}
 */
export const LICENSE_EXCEPTIONS = Object.freeze([
  Object.freeze({
    name: 'elkjs',
    version: '0.12.0',
    spdx: 'EPL-2.0',
    declared: 'EPL-2.0 OR GPL-3.0-or-later',
  }),
  Object.freeze({ name: '@resvg/resvg-js', version: '2.6.2', spdx: 'MPL-2.0', declared: 'MPL-2.0' }),
]);

/**
 * ESM-only dependencies inlined into the CommonJS artefacts of `@mihari/cloudmap`;
 * their permissive notices must be carried in THIRD_PARTY_LICENSES.md.
 * @type {readonly string[]}
 */
export const CJS_BUNDLED_NOTICES = Object.freeze(['jsondiffpatch', 'potpack']);

/** Workspace packages whose production tree is gated, as directory names under `packages/`. */
export const WORKSPACE_PACKAGES = Object.freeze(['cloudmap', 'k8s', 'azure', 'aws', 'gcp', 'cli']);

/**
 * Formats the exceptions as the checker's `--excludePackages` argument.
 * @param {readonly LicenseException[]} exceptions
 * @returns {string}
 */
export const excludePackagesArg = (exceptions) =>
  exceptions.map((exception) => `${exception.name}@${exception.version}`).join(';');
