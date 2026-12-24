// SPDX-License-Identifier: MIT

/**
 * The deployable agents of `deploy/`, checked as artefacts.
 *
 * WHY THESE TESTS LIVE IN THE CLI PACKAGE. `deploy/` is shipped inside this
 * package's tarball (`"files": [..., "deploy", ...]`), the modules bundle this
 * package as the thing they run, and `bootstrap/index.mjs` imports this
 * package's own `exchangeEnrolmentCode`. The templates are this package's
 * surface, so they are tested beside it.
 *
 * WHAT THEY ARE FOR. A Terraform module and a CloudFormation template are
 * configuration, and configuration rots silently: nobody notices a `sensitive`
 * that was dropped in a refactor, or a `NoEcho` that was never added to a new
 * parameter, until a credential is already in somebody's state file. The
 * assertions below are the properties that must hold for the enrolment design
 * to mean anything, written down where a change has to walk past them.
 *
 * WHY THE MODULE LIST IS DISCOVERED AND NOT WRITTEN DOWN. It used to be
 * `['aws-lambda', 'aws-ecs']`, a literal, and the day two more modules landed
 * they inherited none of this — two provider modules claimed in review to
 * "mirror deploy/aws-lambda's credential discipline" and nothing checked the
 * claim. {@link MODULES} is now every directory under `deploy/` that holds a
 * `main.tf`, so a module cannot be added without inheriting these assertions,
 * and the properties below are written in terms of what a credential store IS
 * rather than what one cloud's API is called — Key Vault and Secret Manager are
 * not Secrets Manager, and an assertion spelled `secretsmanager:` can only ever
 * cover a third of the fleet.
 *
 * `terraform validate` and `terraform fmt -check` run only when the binary is
 * on PATH, against a COPY of each module in a temporary directory: `init`
 * writes a provider tree and a lock file, and neither belongs in the repository.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tempDir } from '../testing.js';

/** Repository root of the engine monorepo, four levels above this file. */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const deployRoot = join(repoRoot, 'deploy');

const read = (relative: string): string => readFileSync(join(deployRoot, relative), 'utf8');

/** Every file under `deploy/`, repository-relative, excluding build scratch. */
const deployFiles = (directory = deployRoot, prefix = ''): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '.build' || entry.name === 'node_modules' || entry.name.startsWith('.terraform')) return [];
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    return entry.isDirectory() ? deployFiles(join(directory, entry.name), relative) : [relative];
  });

/**
 * Every Terraform module under `deploy/`: a directory holding a `main.tf`.
 *
 * Discovered, never listed. A new module is a new row in every `it.each` below
 * the moment its directory exists, which is the only way the properties here
 * stay true of the whole fleet rather than of whichever modules were written
 * first.
 */
const MODULES: readonly string[] = readdirSync(deployRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && readdirSync(join(deployRoot, entry.name)).includes('main.tf'))
  .map((entry) => entry.name)
  .sort();

/** Every `.tf` file of one module, repository-relative. */
const moduleFiles = (module: string): readonly string[] =>
  readdirSync(join(deployRoot, module))
    .filter((name) => name.endsWith('.tf'))
    .sort()
    .map((name) => `${module}/${name}`);

/**
 * All the HCL of one module, concatenated.
 *
 * Whole-module rather than a fixed `['main.tf', 'variables.tf', ...]` list:
 * which file a `variable` or a grant lives in is a matter of taste, and the
 * properties asserted here are properties of the module, not of a filename.
 */
const moduleHcl = (module: string): string => moduleFiles(module).map(read).join('\n');

/** One brace-balanced HCL block. */
interface HclBlock {
  /** The block header, e.g. `resource "aws_iam_role" "agent"`. */
  readonly header: string;
  /** The names in the header, in order. */
  readonly labels: readonly string[];
  /** Everything between the outermost braces. */
  readonly body: string;
  /** Offset of the header in the text it came from. */
  readonly start: number;
  /** Offset just past the closing brace. */
  readonly end: number;
}

/**
 * Every top-level block whose header matches, brace-balanced.
 *
 * Deliberately not a general HCL parser: it reads the small, hand-written files
 * of this repository, whose shape the tests also assert.
 */
const hclBlocks = (text: string, header: RegExp): readonly HclBlock[] => {
  const pattern = new RegExp(header.source, `${header.flags.replace(/[gm]/g, '')}gm`);
  const found: HclBlock[] = [];
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const open = text.indexOf('{', start);
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
      if (text[index] === '{') depth += 1;
      else if (text[index] === '}') {
        depth -= 1;
        if (depth === 0) {
          found.push({ header: match[0], labels: match.slice(1).filter((label) => label !== undefined), body: text.slice(open + 1, index), start, end: index + 1 });
          break;
        }
      }
    }
  }
  return found;
};

/** The body of the one block of a kind and name, as the old `hclBlock` did. */
const hclBlock = (text: string, kind: string, name: string): string => {
  const [block] = hclBlocks(text, new RegExp(`${kind}\\s+"${name}"\\s*\\{`));
  expect(block, `no ${kind} "${name}" block`).toBeDefined();
  return block?.body ?? '';
};

/** The same text with every `variable "…" { … }` declaration cut out. */
const withoutVariableBlocks = (text: string): string => {
  const blocks = hclBlocks(text, /^variable\s+"([^"]+)"\s*\{/);
  let out = text;
  // Back to front so the earlier offsets stay valid.
  for (const block of [...blocks].reverse()) out = `${out.slice(0, block.start)}${out.slice(block.end)}`;
  return out;
};

/**
 * The same HCL with its comments removed.
 *
 * The anti-fork assertion below searches for permission strings, and a comment
 * that NAMES the permission it is explaining ("readable with
 * `lambda:GetFunctionConfiguration`") is documentation, not a grant. Only lines
 * with an even number of quotes before the marker are cut, so a `#` inside a
 * string survives.
 */
const withoutComments = (text: string): string =>
  text
    .split('\n')
    .map((line) => {
      const marker = [...line.matchAll(/#|\/\//g)].find((match) => (line.slice(0, match.index).match(/"/g) ?? []).length % 2 === 0);
      return marker === undefined ? line : line.slice(0, marker.index);
    })
    .join('\n');

/** Names declared by `variable "x"` / `output "x"` across a module. */
const declaredNames = (text: string, kind: string): readonly string[] =>
  [...text.matchAll(new RegExp(`^${kind}\\s+"([^"]+)"`, 'gm'))].map((match) => match[1] as string);

/** The two-space-indented keys of a top-level YAML section. */
const yamlSectionKeys = (template: string, section: string): readonly string[] => {
  const lines = template.split('\n');
  const start = lines.findIndex((line) => line === `${section}:`);
  expect(start, `no ${section}: section`).toBeGreaterThanOrEqual(0);
  const keys: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith(' ')) break;
    const match = /^ {2}([A-Za-z][A-Za-z0-9]*):\s*$/.exec(line);
    if (match !== null) keys.push(match[1] as string);
  }
  return keys;
};

/** The block of one two-space-indented YAML key, up to the next one. */
const yamlEntry = (template: string, section: string, key: string): string => {
  const lines = template.split('\n');
  const start = lines.findIndex((line) => line === `${section}:`);
  const from = lines.findIndex((line, index) => index > start && line === `  ${key}:`);
  expect(from, `no ${section}.${key}`).toBeGreaterThan(start);
  const rest = lines.slice(from + 1);
  const until = rest.findIndex((line) => /^ {2}\S/.test(line) || (line !== '' && !line.startsWith(' ')));
  return rest.slice(0, until < 0 ? rest.length : until).join('\n');
};

const terraformOnPath = (): boolean => {
  const probe = spawnSync('terraform', ['version'], { encoding: 'utf8' });
  return probe.status === 0;
};

let temp: Awaited<ReturnType<typeof tempDir>>;

beforeAll(async () => {
  temp = await tempDir();
});
afterAll(async () => {
  await temp.cleanup();
});

describe('the module list is discovered, not written down', () => {
  it('finds a module for every directory under deploy/ that holds Terraform', () => {
    const withHcl = [...new Set(deployFiles().filter((file) => file.endsWith('.tf')).map((file) => file.split('/')[0] as string))].sort();

    // A module that declared its resources somewhere other than `main.tf` would
    // be invisible to MODULES and would inherit none of the assertions below.
    expect(MODULES).toEqual(withHcl);
    expect(MODULES.length).toBeGreaterThan(1);
  });
});

describe('no deployment can carry a token', () => {
  it('has no ingest token literal anywhere under deploy/', () => {
    // `mih_ingest_` assembled from fragments so this assertion cannot match itself.
    const prefix = ['mih', 'ingest', ''].join('_');
    const offenders = deployFiles().filter((file) => read(file).includes(prefix));

    expect(offenders).toEqual([]);
  });

  it.each(MODULES)('%s declares no variable or output that looks like a token', (module) => {
    const named = [...declaredNames(moduleHcl(module), 'variable'), ...declaredNames(moduleHcl(module), 'output')];

    // "token", "secret_string", "credential" as a VALUE. An ARN, an id, a URI
    // or a name is an ADDRESS and stays allowed: `token_secret_id` says where
    // the agent will put its token, and reaching what it points at needs the
    // grant asserted further down. The value-side assertion below is what
    // actually forbids a credential leaving through an output.
    const credentialWord = /(^|_)(token|secretstring|password|credential)($|_)/i;
    const addressSuffix = /_(id|ids|arn|arns|uri|url|name|names)$/;
    const suspicious = named.filter((name) => credentialWord.test(name) && !addressSuffix.test(name));

    expect(suspicious).toEqual([]);
  });

  it.each(MODULES)('%s has no output whose VALUE is a credential', (module) => {
    // The name heuristic above is a smell test; this is the property. State is
    // a file customers copy around, and an output is state: `sensitive = true`
    // hides a value from the console and from nothing else.
    const offenders = hclBlocks(moduleHcl(module), /^output\s+"([^"]+)"\s*\{/).filter((output) =>
      /var\.enrolment_code|var\.stack_nonce|\w+_wo\b|secret_string|secret_data/.test(output.body),
    );

    expect(offenders.map((output) => output.labels[0])).toEqual([]);
  });

  it('declares no CloudFormation parameter or output that looks like a token', () => {
    const template = read('aws-cloudformation/quick-create.yaml');
    const named = [...yamlSectionKeys(template, 'Parameters'), ...yamlSectionKeys(template, 'Outputs')];

    expect(named.filter((name) => /token|password|credential/i.test(name))).toEqual([]);
    // The enrolment pair is what travels instead, and it is declared.
    expect(named).toContain('EnrolmentCode');
    expect(named).toContain('StackNonce');
  });
});

describe('the enrolment inputs are marked unpersistable', () => {
  it.each(MODULES)('%s marks enrolment_code and stack_nonce sensitive and ephemeral', (module) => {
    const hcl = moduleHcl(module);

    for (const name of ['enrolment_code', 'stack_nonce']) {
      const block = hclBlock(hcl, 'variable', name);
      // `sensitive` only hides the value from the CLI's own output; `ephemeral`
      // is what stops Terraform writing it to state or to a saved plan.
      expect(block, `${name} must be sensitive`).toMatch(/^\s*sensitive\s*=\s*true$/m);
      expect(block, `${name} must be ephemeral`).toMatch(/^\s*ephemeral\s*=\s*true$/m);
    }
  });

  it.each(MODULES)('%s requires a Terraform new enough for write-only arguments', (module) => {
    // `ephemeral` is 1.10; a write-only argument, the only place an ephemeral
    // value may land, is 1.11. Declaring the first without the second gives an
    // apply that fails after the role and the function already exist.
    //
    // Parsed rather than pattern-matched: `">= 1.11"` and `">= 1.11.0"` are the
    // same floor, and a regex that accepted only one of the two spellings let
    // an entire module past this assertion once already.
    const declared = /required_version\s*=\s*"([^"]+)"/.exec(moduleHcl(module))?.[1];
    expect(declared, `${module} declares no required_version`).toBeDefined();
    expect(declared, 'the constraint must be a floor, not a pin').toMatch(/^>=\s*\d/);

    const floor = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(declared ?? '');
    const [major, minor] = [Number(floor?.[1]), Number(floor?.[2])];
    expect(major * 1000 + minor, `${declared} is older than 1.11`).toBeGreaterThanOrEqual(1 * 1000 + 11);
  });

  it.each(MODULES)('%s sends the enrolment pair to a write-only argument and nowhere else', (module) => {
    // A variable's own `validation` block has to name it, so the declarations
    // are cut out first; every remaining mention is a real destination.
    const hcl = withoutVariableBlocks(moduleHcl(module));
    const uses = [...hcl.matchAll(/var\.(enrolment_code|stack_nonce)/g)];

    expect(uses, 'the pair must be used exactly once each').toHaveLength(2);
    expect([...new Set(uses.map((use) => use[1]))].sort()).toEqual(['enrolment_code', 'stack_nonce']);

    const arguments_ = new Set<string>();
    for (const use of uses) {
      // The argument being assigned is the last one opened at the start of a line.
      const assignment = [...hcl.slice(0, use.index).matchAll(/^[ \t]*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].at(-1);
      expect(assignment?.[1], `${module}: var.${use[1]} must land in a write-only (…_wo) argument`).toMatch(/_wo$/);
      arguments_.add(assignment?.[1] ?? '');
    }

    for (const argument of arguments_) {
      // With no value in state there is nothing for Terraform to diff, so a
      // re-enrolment is invisible without an explicit counter beside it.
      expect(hcl, `${module}: ${argument} needs a ${argument}_version counter`).toMatch(new RegExp(`^\\s*${argument}_version\\s*=`, 'm'));

      // The persisting twin — `secret_string`, `value`, `secret_data` — must not
      // also be set on the resource that carries the write-only one, or the
      // value is in state anyway and the whole mechanism is decoration.
      const base = argument.replace(/_wo$/, '');
      const carrier = hclBlocks(hcl, /^resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/).find((block) => block.body.includes(`${argument} `) || block.body.includes(`${argument}=`));
      expect(carrier, `${module}: no resource carries ${argument}`).toBeDefined();
      expect(carrier?.body, `${module}: ${base} is written to state`).not.toMatch(new RegExp(`^\\s*${base}\\s*=`, 'm'));
    }
  });

  it('marks both CloudFormation enrolment parameters NoEcho', () => {
    const template = read('aws-cloudformation/quick-create.yaml');

    for (const name of ['EnrolmentCode', 'StackNonce']) {
      expect(yamlEntry(template, 'Parameters', name), `${name} must be NoEcho`).toMatch(/^\s*NoEcho:\s*true$/m);
    }
  });
});

/**
 * Permission literals that name an operation on a CREDENTIAL STORE.
 *
 * One pattern per cloud, because the three products are not the same product:
 * AWS grants verbs on a secret, GCP grants a predefined role on a secret, and
 * Azure Key Vault grants an RBAC role at a scope. What they have in common —
 * and what is asserted — is that none of them may confer administration or
 * destruction, and that the grant is scoped to the store this module manages.
 */
const CREDENTIAL_GRANT_PATTERNS: readonly RegExp[] = [
  /"(secretsmanager:[A-Za-z]+)"/g, // AWS Secrets Manager action
  /"(roles\/secretmanager\.[A-Za-z]+)"/g, // GCP Secret Manager predefined role
  /"(Key Vault [A-Za-z ]+)"/g, // Azure Key Vault RBAC role
];

const credentialGrants = (module: string): readonly string[] => {
  const hcl = moduleHcl(module);
  return CREDENTIAL_GRANT_PATTERNS.flatMap((pattern) => [...hcl.matchAll(pattern)].map((match) => match[1] as string));
};

describe('the credential store grant', () => {
  it.each(MODULES)('%s grants no administration or destruction of its credential store', (module) => {
    const grants = credentialGrants(module);

    // Every module keeps a credential somewhere: it reads an enrolment envelope
    // and writes back the token it buys. A module with no grant at all here has
    // either stopped doing that or has started spelling it in a way this
    // assertion cannot see, and both need a human.
    expect(grants.length, `${module} grants nothing on a credential store`).toBeGreaterThan(0);

    // Read and write are the job. Destroy, purge, restore and administer are
    // not: a compromised agent must not be able to delete the customer's
    // secrets or hand the store to somebody else.
    //
    // Azure has no built-in role narrower than "Key Vault Secrets Officer" that
    // can CREATE a secret, and the agent must create the token secret, so the
    // Azure grant is wider than the AWS pair by the limits of the platform. It
    // is bounded by scope instead — asserted below.
    const forbidden = /admin|owner|contributor|editor|delete|destroy|purge|restore|backup|\*/i;
    expect(grants.filter((grant) => forbidden.test(grant))).toEqual([]);
  });

  it.each(MODULES)('%s grants nothing on a wildcard resource', (module) => {
    const hcl = moduleHcl(module);

    // `"${…arn}:*"` is a prefix on one named resource and stays allowed; a bare
    // `"*"` is every secret in the account.
    expect(hcl, 'a bare "*" resource').not.toMatch(/=\s*\[\s*"\*"\s*,?\s*\]/);
    expect(hcl, 'a bare "*" scope').not.toMatch(/^\s*(scope|secret_id|resources?)\s*=\s*"\*"/m);
  });

  it.each(MODULES)('%s scopes every credential grant to a resource it manages', (module) => {
    const hcl = moduleHcl(module);
    const grantBlocks = hclBlocks(hcl, /^(?:resource|data)\s+"([^"]+)"\s+"([^"]+)"\s*\{/).filter((block) =>
      CREDENTIAL_GRANT_PATTERNS.some((pattern) => new RegExp(pattern.source).test(block.body)),
    );

    expect(grantBlocks.length, `${module} declares no credential grant block`).toBeGreaterThan(0);
    for (const block of grantBlocks) {
      // The target is an expression referring to something this module makes or
      // was handed (`local.vault_id`, `aws_secretsmanager_secret.agent.arn`,
      // `google_secret_manager_secret.token.secret_id`) — never a literal the
      // module invented and never an account-wide scope.
      const target = /^\s*(resources?|scope|secret_id|secret)\s*=\s*(.+)$/m.exec(block.body)?.[2] ?? '';
      expect(target, `${module}: ${block.header} names no target`).not.toBe('');
      expect(target, `${module}: ${block.header} targets a literal, not a managed resource`).toMatch(/(aws_|google_|azurerm_|local\.|var\.)/);
    }
  });

  it.each(MODULES.filter((module) => moduleHcl(module).includes('secretsmanager:')))(
    '%s grants exactly two secretsmanager actions on exactly one ARN',
    (module) => {
      // Kept for the modules that use Secrets Manager, where the API is verb-level
      // and the grant CAN be exactly two verbs. Selected by what the module
      // contains rather than by its name, so a new AWS module inherits it.
      const document = hclBlock(moduleHcl(module), 'data "aws_iam_policy_document"', 'agent_secret');

      const actions = [...document.matchAll(/"([a-z0-9-]+:[A-Za-z]+)"/g)].map((match) => match[1] as string);
      expect(actions).toEqual(['secretsmanager:GetSecretValue', 'secretsmanager:PutSecretValue']);

      const resources = /resources\s*=\s*\[([^\]]*)\]/.exec(document)?.[1] ?? '';
      expect(resources.split(',').filter((entry) => entry.trim() !== '')).toHaveLength(1);
      expect(resources).toContain('aws_secretsmanager_secret.agent.arn');
    },
  );

  it('grants the same two actions, and no others, in the quick-create template', () => {
    const template = read('aws-cloudformation/quick-create.yaml');
    const actions = [...template.matchAll(/secretsmanager:[A-Za-z]+/g)].map((match) => match[0]);

    expect([...new Set(actions)].sort()).toEqual(['secretsmanager:GetSecretValue', 'secretsmanager:PutSecretValue']);
  });

  it('grants no secretsmanager write beyond PutSecretValue anywhere under deploy/', () => {
    const everything = deployFiles().map((file) => read(file)).join('\n');
    const actions = [...everything.matchAll(/secretsmanager:[A-Za-z]+/g)].map((match) => match[0]);

    expect([...new Set(actions)].sort()).toEqual(['secretsmanager:GetSecretValue', 'secretsmanager:PutSecretValue']);
  });
});

/**
 * The handles through which a module may obtain its inventory grant.
 *
 * Every one of them resolves to a document generated from the engine's own
 * policy source: `data.external…policy_json` is `cloudmap policy aws` verbatim,
 * `var.agent_roles` comes from `roles.auto.tfvars.json` which
 * `scripts/sync-gcp-roles.mjs` writes from `src/policy/gcp.yaml`, and
 * `var.role_definition_name` is the single built-in role `src/policy/azure.json`
 * names. A module that grants inventory access some other way has to add its
 * handle here on purpose, in front of a reviewer.
 */
const GENERATED_INVENTORY_SOURCES: readonly RegExp[] = [/data\.external\.\w+\.result\.policy_json/, /var\.agent_roles/, /var\.role_definition_name/];

describe('the inventory policy has exactly one source', () => {
  it('keeps the embedded CloudFormation copy identical to the engine document', () => {
    const result = spawnSync(process.execPath, [join(deployRoot, 'aws-cloudformation', 'sync-policy.mjs'), '--check'], { encoding: 'utf8' });

    expect(`${result.stdout}${result.stderr}`).not.toContain('[FAIL]');
    expect(result.status).toBe(0);
  });

  it.each(MODULES)('%s takes its inventory grant from the generated document', (module) => {
    const hcl = moduleHcl(module);
    const used = GENERATED_INVENTORY_SOURCES.filter((source) => source.test(hcl));

    expect(used.length, `${module} grants inventory access from no generated source`).toBeGreaterThan(0);
  });

  it.each(MODULES)('%s never writes a permission of the published document by hand', (module) => {
    const hcl = moduleHcl(module);
    const policyDir = join(repoRoot, 'packages', 'cloudmap', 'src', 'policy');

    // The AWS document, action by action, and the GCP roles: a forked copy in a
    // module would drift the first time a service was added to the discoverer,
    // and the customer would find out through a `denied` coverage row weeks
    // later. Azure's document is a single built-in role NAME, which a module
    // must be able to say out loud, so it has nothing to check here.
    const aws = JSON.parse(readFileSync(join(policyDir, 'aws.json'), 'utf8')) as { readonly Statement: readonly { readonly Action: string | readonly string[] }[] };
    const awsActions = aws.Statement.flatMap((statement) => (Array.isArray(statement.Action) ? [...statement.Action] : [statement.Action as string]));
    const gcpRoles = [...readFileSync(join(policyDir, 'gcp.yaml'), 'utf8').matchAll(/^\s*-\s*(roles\/[\w.]+)\s*$/gm)].map((match) => match[1] as string);

    const code = withoutComments(hcl);
    const forked = [...awsActions, ...gcpRoles].filter((permission) => code.includes(permission));
    expect(forked, `${module} spells the published inventory document out by hand`).toEqual([]);
    expect(code).not.toContain('CloudmapInventoryRead');
  });
});

describe('the first run does not wait for the schedule', () => {
  it('invokes the Lambda during apply', () => {
    const main = read('aws-lambda/main.tf');
    const invocation = hclBlock(main, 'resource "aws_lambda_invocation"', 'first_run');

    expect(invocation).toContain('RequestType');
    expect(invocation).toContain('"Create"');
  });

  it('invokes the same Lambda from a CloudFormation custom resource', () => {
    const template = read('aws-cloudformation/quick-create.yaml');
    const firstRun = yamlEntry(template, 'Resources', 'FirstRun');

    expect(firstRun).toContain('AWS::CloudFormation::CustomResource');
    expect(firstRun).toContain('ServiceToken');
    expect(firstRun).toContain('AgentFunction');
    // CloudFormation supplies RequestType: Create itself; the handler answers it.
    expect(read('bootstrap/index.mjs')).toContain("event.RequestType === 'Delete'");
  });

  it('defaults the schedule to fifteen minutes on the Lambda module', () => {
    const block = hclBlock(read('aws-lambda/variables.tf'), 'variable', 'schedule_minutes');

    expect(block).toMatch(/^\s*default\s*=\s*15$/m);
    expect(read('aws-lambda/main.tf')).toContain('rate(${var.schedule_minutes} minutes)');
  });
});

describe('the deployed agent', () => {
  it('runs on nodejs22.x', () => {
    expect(read('aws-lambda/main.tf')).toContain('runtime       = "nodejs22.x"');
    expect(read('aws-cloudformation/quick-create.yaml')).toContain('Runtime: nodejs22.x');
  });

  it('runs an account-scoped discovery push', () => {
    const bootstrap = read('bootstrap/index.mjs');

    expect(bootstrap).toContain("'discover', 'aws', '--scope'");
    expect(bootstrap).toContain("'--push'");
    expect(bootstrap).toContain("env('CLOUDMAP_SCOPE', 'account')");
  });

  it('pins the CloudFormation artefact to an object version', () => {
    const template = read('aws-cloudformation/quick-create.yaml');

    expect(template).toContain('S3ObjectVersion');
    // Required and defaulted to nothing: an unpinned object is code that can
    // change under a stack that was already reviewed.
    expect(yamlEntry(template, 'Parameters', 'AgentObjectVersion')).not.toMatch(/^\s*Default:/m);
  });

  it('verifies the tarball before installing it', () => {
    const script = join(deployRoot, 'aws-lambda', 'build-bundle.mjs');
    const tarball = join(temp.path, 'fake-agent.tgz');
    // A file whose bytes are plainly not the pinned release.
    cpSync(join(deployRoot, 'bootstrap', 'index.mjs'), tarball);

    const result = spawnSync(process.execPath, [script], {
      input: JSON.stringify({
        tarball,
        integrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        aws_version: '0.1.0',
        sdk_version: '3.744.0',
        bootstrap: join(deployRoot, 'bootstrap', 'index.mjs'),
        build_dir: join(temp.path, 'build'),
      }),
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('integrity mismatch');
    // Nothing was installed: the check is before npm, not after it.
    expect(() => statSync(join(temp.path, 'build', 'stage', 'node_modules'))).toThrow();
  });
});

/** The comment syntax of every file type under `deploy/` that can carry one. */
const COMMENT_PREFIX: Readonly<Record<string, string>> = {
  '.tf': '#',
  '.tfvars': '#',
  '.yaml': '#',
  '.yml': '#',
  '.sh': '#',
  '.service': '#',
  '.mjs': '//',
  '.js': '//',
  '.ts': '//',
};

/** Prose and generated data: no comment syntax, so no header to carry. */
const HEADERLESS_EXTENSIONS: readonly string[] = ['.md', '.json'];

const commentPrefix = (file: string): string | undefined => {
  if (file.endsWith('/Dockerfile') || file === 'Dockerfile') return '#';
  const extension = /\.[^./]+$/.exec(file)?.[0] ?? '';
  return COMMENT_PREFIX[extension];
};

describe('every deploy file carries the licence header', () => {
  const headered = deployFiles().filter((file) => commentPrefix(file) !== undefined);

  it('leaves nothing out but prose and generated data', () => {
    // The old version of this suite listed ten filenames by hand, which is how
    // two provider modules shipped without ever being checked. The list is now
    // the directory; what escapes it has to be a file type that genuinely
    // cannot hold a comment.
    const skipped = deployFiles().filter((file) => commentPrefix(file) === undefined);

    expect(skipped.filter((file) => !HEADERLESS_EXTENSIONS.some((extension) => file.endsWith(extension)))).toEqual([]);
    expect(headered.length).toBeGreaterThan(10);
  });

  it.each(headered)('%s', (file) => {
    const lines = read(file).split('\n');
    // A shebang has to come first; the header sits under it.
    const first = lines[0]?.startsWith('#!') === true ? lines[1] : lines[0];

    expect(first).toBe(`${commentPrefix(file) as string} SPDX-License-Identifier: MIT`);
  });
});

describe('the modules are valid Terraform', () => {
  const available = terraformOnPath();

  it.runIf(available).each(MODULES)(
    '%s passes terraform fmt -check and terraform validate',
    (module) => {
      const workspace = join(temp.path, `tf-${module}`);
      cpSync(join(deployRoot, module), workspace, { recursive: true, filter: (source) => source.endsWith('.tf') || source.endsWith('.tfvars.json') || statSync(source).isDirectory() });
      // A shared plugin cache: two `init`s that each download a provider would
      // make this the slowest test in the repository.
      const env = { ...process.env, TF_PLUGIN_CACHE_DIR: join(temp.path, 'tf-plugins'), TF_IN_AUTOMATION: '1' };
      spawnSync('mkdir', ['-p', join(temp.path, 'tf-plugins')]);

      const format = spawnSync('terraform', ['fmt', '-check', '-diff'], { cwd: workspace, encoding: 'utf8', env });
      expect(format.stdout, 'terraform fmt would rewrite these files').toBe('');
      expect(format.status).toBe(0);

      const init = spawnSync('terraform', ['init', '-backend=false', '-input=false', '-no-color'], { cwd: workspace, encoding: 'utf8', env });
      if (init.status !== 0) {
        // No registry reachable. The structural assertions above still ran; the
        // schema check is the part that needs a provider and it is skipped.
        expect(init.stderr).toMatch(/registry|network|dial|timeout|proxy/i);
        return;
      }

      const validate = spawnSync('terraform', ['validate', '-no-color'], { cwd: workspace, encoding: 'utf8', env });
      expect(`${validate.stdout}${validate.stderr}`).not.toMatch(/Error:/);
      expect(validate.status).toBe(0);
    },
    300_000,
  );
});
