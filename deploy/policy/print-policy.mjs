// SPDX-License-Identifier: MIT

/**
 * `cloudmap policy aws`, wrapped as a `data "external"` program so a Terraform
 * module can attach the least-privilege inventory policy WITHOUT carrying a copy
 * of it.
 *
 * WHY NO MODULE MAY FORK THE POLICY. The document is the contract a customer's
 * security team reviews before an agent is allowed anywhere near their account.
 * A second copy in a Terraform module is a copy that drifts the day a service is
 * added to the discoverer, and the customer finds out weeks later through a
 * `denied` coverage row rather than through a pull request. There is one source,
 * `packages/cloudmap/src/policy/aws.json`, the CLI prints it verbatim, and this
 * is how HCL reaches it.
 *
 * The Lambda module does not use this program: it already installs the CLI to
 * build its bundle, so it reads the policy out of the exact version it is about
 * to deploy, which is stronger. This exists for the modules that deploy a
 * container image and have no bundle to read from.
 *
 * Query fields, all strings:
 *   `version`   - version of `@mihari/cloudmap-cli` to print the policy of.
 *   `build_dir` - where the answer is cached; `data "external"` runs on every
 *                 refresh and `npx` on every `terraform plan` is not acceptable.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Cache marker, keyed by the version whose policy it holds. */
const CACHE_FILE = '.cloudmap-policy.json';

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
 * @param {string} version
 * @returns {string} the policy document, verbatim
 */
const printPolicy = (version) => {
  const specifier = version === '' ? '@mihari/cloudmap-cli' : `@mihari/cloudmap-cli@${version}`;
  // stderr carries the operator caveats the command prints beside the document;
  // they are deliberately not part of it, and they are not JSON.
  return execFileSync('npx', ['--yes', specifier, 'policy', 'aws'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 2] });
};

const main = async () => {
  const query = await readQuery();
  const version = query.version ?? '';
  const buildDir = resolve(query.build_dir ?? '.build');
  mkdirSync(buildDir, { recursive: true });
  const marker = join(buildDir, CACHE_FILE);

  if (existsSync(marker)) {
    try {
      const previous = JSON.parse(readFileSync(marker, 'utf8'));
      if (previous.version === version && typeof previous.result?.policy_json === 'string') {
        process.stdout.write(`${JSON.stringify(previous.result)}\n`);
        return;
      }
    } catch {
      // A corrupt cache is not an error; it is a reason to ask again.
    }
  }

  const result = { policy_json: printPolicy(version), version: version === '' ? 'latest' : version };
  writeFileSync(marker, `${JSON.stringify({ version, result }, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(result)}\n`);
};

main().catch((error) => {
  process.stderr.write(`[cloudmap] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
