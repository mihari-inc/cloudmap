// SPDX-License-Identifier: MIT

/**
 * Builds the Lambda bundle on the machine running `terraform apply`, from the
 * published npm tarball, and refuses to build one it cannot vouch for.
 *
 * WHY THE MODULE BUILDS IT INSTEAD OF DOWNLOADING A ZIP WE PUBLISHED. A zip in
 * a bucket is a binary the customer cannot diff against anything. A tarball from
 * npm is the same artefact their own supply-chain tooling already watches, it is
 * covered by npm provenance, and its `integrity` is a value they can pin in
 * their own repository and review in a pull request. Building locally also means
 * the bundle is never a cross-account read from infrastructure we control.
 *
 * WHY IT IS A `data "external"` PROGRAM. A `local-exec` provisioner runs during
 * apply, after the plan has already decided what the Lambda's source is, so the
 * first apply would upload nothing and the second would upload yesterday's
 * build. A data source runs during REFRESH, before the plan is built, so the
 * bundle exists by the time `aws_lambda_function` is planned. The protocol is
 * narrow on purpose: a JSON object of strings in on stdin, a JSON object of
 * strings out on stdout, and nothing but that on stdout ever.
 *
 * THE INTEGRITY CHECK IS BEFORE THE INSTALL, NOT AFTER IT. `npm install` runs
 * lifecycle scripts unless told not to, and a package whose bytes are wrong has
 * to be rejected before any of its code can run. So the tarball is fetched (or
 * taken from disk), hashed, compared, and only then handed to npm with
 * `--ignore-scripts`.
 *
 * THE IAM POLICY COMES OUT OF THE BUNDLE, NOT OUT OF THIS REPOSITORY. The
 * inventory-read document is whatever `cloudmap policy aws` prints from the
 * version that was just installed, captured here and handed to `iam.tf` as a
 * string. There is therefore exactly one copy of that policy in existence, the
 * engine's own `src/policy/aws.json`, and the role a customer attaches can never
 * drift from the agent they actually deployed.
 *
 * Query fields, all strings because `external` allows nothing else:
 *   `version`      - version of `@mihari/cloudmap-cli` to bundle.
 *   `integrity`    - expected `sha512-<base64>` of its tarball; `""` disables
 *                    the comparison and prints the observed value instead.
 *   `tarball`      - path of a tarball to use instead of fetching one; the
 *                    air-gapped path, and what the tests exercise.
 *   `aws_version`  - version of `@mihari/cloudmap-aws`.
 *   `sdk_version`  - version of `@aws-sdk/client-secrets-manager`.
 *   `bootstrap`    - path of the shared bootstrap, copied in as `index.mjs`.
 *   `build_dir`    - where the staged bundle and its cache marker are written.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Prefix of a Subresource Integrity value, and the only algorithm accepted here. */
const SRI_PREFIX = 'sha512-';

/** Marker recording what the staged bundle was built from; keeps `plan` cheap. */
const CACHE_FILE = '.cloudmap-build.json';

/**
 * @returns {Promise<Record<string, string>>} the query object Terraform sent
 */
const readQuery = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  const value = JSON.parse(text);
  if (typeof value !== 'object' || value === null) throw new Error('the query is not a JSON object');
  return value;
};

/**
 * @param {Buffer | string} bytes
 * @returns {string} `sha512-<base64>`, the same shape npm records as `integrity`
 */
const sri = (bytes) => `${SRI_PREFIX}${createHash('sha512').update(bytes).digest('base64')}`;

/**
 * Runs a command with its output on stderr, so stdout stays pure JSON.
 *
 * @param {string} command
 * @param {readonly string[]} args
 * @param {string} cwd
 */
const runQuiet = (command, args, cwd) => {
  execFileSync(command, [...args], { cwd, stdio: ['ignore', 2, 2], env: process.env });
};

/**
 * The tarball to bundle: the one on disk, or the one npm packs from the registry.
 *
 * @param {Record<string, string>} query
 * @param {string} buildDir
 * @returns {string} absolute path of the tarball
 */
const fetchTarball = (query, buildDir) => {
  const local = query.tarball ?? '';
  if (local !== '') {
    const path = resolve(local);
    if (!existsSync(path)) throw new Error(`tarball ${path} does not exist`);
    return path;
  }
  const version = query.version ?? '';
  if (version === '') throw new Error('neither "tarball" nor "version" was given');
  const destination = join(buildDir, 'tarballs');
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  runQuiet('npm', ['pack', `@mihari/cloudmap-cli@${version}`, '--pack-destination', destination], buildDir);
  const packed = readdirSync(destination).filter((name) => name.endsWith('.tgz'));
  if (packed.length !== 1) throw new Error(`npm pack produced ${String(packed.length)} tarballs, expected exactly 1`);
  return join(destination, packed[0]);
};

/**
 * Compares the tarball against the pinned integrity, or reports the observed one.
 *
 * @param {string} tarball
 * @param {string} expected `sha512-<base64>`, or `""` to only observe
 * @returns {string} the observed integrity
 * @throws {Error} when a pin was given and the bytes do not match it
 */
export const verifyIntegrity = (tarball, expected) => {
  const observed = sri(readFileSync(tarball));
  if (expected === '') {
    process.stderr.write(
      `[cloudmap] agent_package_integrity is unset; observed ${observed}. Pin it so a later apply cannot silently build different bytes.\n`,
    );
    return observed;
  }
  if (!expected.startsWith(SRI_PREFIX)) {
    throw new Error(`agent_package_integrity must start with "${SRI_PREFIX}", got "${expected}"`);
  }
  if (observed !== expected) {
    throw new Error(
      `integrity mismatch for ${tarball}: expected ${expected}, got ${observed}. Refusing to build a bundle from bytes that are not the pinned release.`,
    );
  }
  return observed;
};

/**
 * Stages the bundle: the pinned dependencies and the bootstrap as `index.mjs`.
 *
 * @param {Record<string, string>} query
 * @param {string} directory
 * @param {string} tarball
 */
const install = (query, directory, tarball) => {
  const awsVersion = query.aws_version ?? '';
  const sdkVersion = query.sdk_version ?? '';
  if (awsVersion === '' || sdkVersion === '') throw new Error('"aws_version" and "sdk_version" are required');

  writeFileSync(
    join(directory, 'package.json'),
    `${JSON.stringify(
      {
        name: 'cloudmap-agent-bundle',
        private: true,
        type: 'module',
        // The Lambda handler is `index.handler`; the container runs the same file.
        main: 'index.mjs',
        dependencies: {
          '@mihari/cloudmap-cli': `file:${tarball}`,
          '@mihari/cloudmap-aws': awsVersion,
          '@aws-sdk/client-secrets-manager': sdkVersion,
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  // `--ignore-scripts`: nothing in this tree needs a lifecycle script, and a
  // bundle built on an operator's workstation must not run one.
  runQuiet('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], directory);

  const bootstrap = query.bootstrap ?? '';
  if (bootstrap === '') throw new Error('"bootstrap" is required');
  copyFileSync(resolve(bootstrap), join(directory, 'index.mjs'));
};

/**
 * `cloudmap policy aws`, run from the bundle that was just installed.
 *
 * @param {string} directory
 * @returns {string} the least-privilege inventory-read document, verbatim
 */
const policyOf = (directory) => {
  const binary = join(directory, 'node_modules', '@mihari', 'cloudmap-cli', 'bin', 'cloudmap.mjs');
  // stderr is where the command writes its operator caveats; they are not JSON.
  return execFileSync(process.execPath, [binary, 'policy', 'aws'], { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 2] });
};

/**
 * What the staged bundle was built from. A plan that would rebuild the same
 * bytes reuses them instead: `data "external"` runs on every refresh, and an
 * `npm install` on every `terraform plan` would make the module unusable.
 *
 * @param {Record<string, string>} query
 * @returns {string}
 */
const cacheKey = (query) => {
  const bootstrap = query.bootstrap ?? '';
  return sri(
    JSON.stringify({
      version: query.version ?? '',
      integrity: query.integrity ?? '',
      tarball: query.tarball ?? '',
      aws_version: query.aws_version ?? '',
      sdk_version: query.sdk_version ?? '',
      bootstrap: bootstrap === '' ? '' : sri(readFileSync(resolve(bootstrap))),
    }),
  );
};

/**
 * @param {string} buildDir
 * @param {string} key
 * @returns {Record<string, string> | undefined} the previous result, when it still applies
 */
const cached = (buildDir, key) => {
  const marker = join(buildDir, CACHE_FILE);
  if (!existsSync(marker)) return undefined;
  try {
    const previous = JSON.parse(readFileSync(marker, 'utf8'));
    if (previous.key !== key || !existsSync(previous.result?.dir ?? '')) return undefined;
    return previous.result;
  } catch {
    return undefined;
  }
};

const main = async () => {
  const query = await readQuery();
  const buildDir = resolve(query.build_dir ?? '.build');
  mkdirSync(buildDir, { recursive: true });
  const key = cacheKey(query);

  const reuse = cached(buildDir, key);
  if (reuse !== undefined) {
    process.stdout.write(`${JSON.stringify(reuse)}\n`);
    return;
  }

  const stage = join(buildDir, 'stage');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  const tarball = fetchTarball(query, buildDir);
  const integrity = verifyIntegrity(tarball, query.integrity ?? '');
  install(query, stage, tarball);

  const result = { dir: stage, integrity, version: query.version ?? 'local', policy_json: policyOf(stage) };
  writeFileSync(join(buildDir, CACHE_FILE), `${JSON.stringify({ key, result }, null, 2)}\n`, 'utf8');
  // Terraform reads this and nothing else from stdout.
  process.stdout.write(`${JSON.stringify(result)}\n`);
};

main().catch((error) => {
  process.stderr.write(`[cloudmap] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
