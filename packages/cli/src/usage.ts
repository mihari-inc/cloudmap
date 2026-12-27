// SPDX-License-Identifier: MIT

/**
 * Exit codes and the top-level usage text.
 *
 * The exit codes are the single table the whole project references; a command
 * returns one of them and never calls `process.exit()` itself.
 */

/** Everything went well. */
export const EXIT_OK = 0;
/** Unexpected error: unknown command, bad flags, I/O, uncaught exception. */
export const EXIT_ERROR = 1;
/** Partial coverage: the snapshot was produced but at least one coverage row is not `ok`. */
export const EXIT_PARTIAL = 2;
/** Validation error: the input, or the snapshot produced from it, fails `cloudmap.snapshot/v1`. */
export const EXIT_VALIDATION = 3;
/** Authentication, authorisation or a missing credential. */
export const EXIT_AUTH = 4;
/** The server refused the push (pending scope, quota, payload too large, rate limit). */
export const EXIT_REFUSED = 5;

/** Commands this build ships, in the order the usage text lists them. */
export const COMMAND_NAMES = Object.freeze([
  'import',
  'validate',
  'diff',
  'layout',
  'render',
  'serve',
  'blueprint',
  'manual',
  'discover',
  'agent',
  'push',
  'keygen',
  'policy',
  'price',
  'posture',
  'icons',
  'doctor',
] as const);

/** One of the shipped command names. */
export type CommandName = (typeof COMMAND_NAMES)[number];

/** `true` when `value` names a shipped command. */
export const isCommandName = (value: string): value is CommandName =>
  (COMMAND_NAMES as readonly string[]).includes(value);

/** Flags that print help instead of running anything. */
export const HELP_FLAGS: ReadonlySet<string> = new Set(['-h', '--help', 'help']);

/** Flags that print the version of this package instead of running anything. */
export const VERSION_FLAGS: ReadonlySet<string> = new Set(['-v', '--version']);

/** Top-level usage text. Never prints a literal version number, never advertises the bare package. */
export const USAGE = [
  'Usage: npx @mihari/cloudmap-cli <command> [options]',
  '',
  'Cloud topology from infrastructure-as-code state or a snapshot file.',
  '',
  'Commands:',
  '  import     Import infrastructure as code (tf, cfn, cdk, pulumi, hcl)',
  '  validate   Check a file against the cloudmap.snapshot/v1 schema',
  '  diff       Compare two snapshots (markdown or JSON)',
  '  layout     Lay a snapshot out into a scene graph',
  '  render     Render a snapshot or a scene (svg, png, json, drawio, d2, mermaid)',
  '  serve      Serve a local viewer on the loopback interface',
  '  blueprint  Create, check, draw and compare a cloudmap.blueprint/v1 document',
  '  manual     Fold an op log onto a snapshot, and explain one op',
  '  discover   Discover a live estate (k8s, aws, azure, gcp) through an optional provider package',
  '  agent      Keep discovering and pushing on the interval the server returns',
  '  push       Send a snapshot to an ingest endpoint, signed',
  '  keygen     Generate an Ed25519 agent key pair and print its fingerprint',
  '  policy     Print the least-privilege read policy of a provider',
  '  price      Estimate the list price of a snapshot from a local price cache',
  '  posture    Run a posture scanner in this estate and map its findings',
  '  icons      Fetch a vendor icon set onto this machine, under the vendor’s own terms',
  '  doctor     Report Node, optional binaries and optional packages',
  '',
  'Options:',
  '  -h, --help     Show this help and exit',
  '  -v, --version  Show the version of this package and exit',
  '',
  'Run "npx @mihari/cloudmap-cli <command> --help" for the flags of one command.',
  '',
  'Exit codes: 0 ok, 1 error, 2 partial coverage, 3 validation, 4 auth, 5 server refused.',
  '',
  'Note: the bare "cloudmap" package on npm is an unrelated project, and this',
  'project is not affiliated with, or endorsed by, Amazon Web Services.',
  'Only "npx @mihari/cloudmap-cli" is documented and supported.',
].join('\n');
