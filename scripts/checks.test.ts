// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { FORBIDDEN_PATTERNS, findForbiddenText } from './lib/forbidden-text.mjs';
import { hasSpdxHeader, headerProblem, licenseOf, needsSpdxHeader } from './lib/headers.mjs';
import { DERIVED_SOURCES, WORKSPACE_PACKAGES, packageLicense } from './lib/license-policy.mjs';
import { planSubpathChecks, resolveTarget } from './lib/pack-smoke-plan.mjs';
import {
  CLI_ONLY_FORBIDDEN_PACKAGES,
  CLOUD_SDK_SCOPES,
  SDK_FREE_PACKAGES,
  CONSUMER_ISOLATION_POLICIES,
  PROVIDER_PACKAGES,
  declaredCloudDependencies,
  forbiddenPresent,
} from './lib/pack-isolation.mjs';
import { promisedFiles, subpathsNeedingTypesVersions, targetsOf } from './lib/exports-map.mjs';
import { closureFiles, distEntries, moduleClosure } from './lib/esm-closure.mjs';
import { PROVIDER_TABLE_MARKERS, providerTableHits } from './lib/provider-tables.mjs';
import { listRepositoryFiles } from './lib/tracked-files.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));
const readJson = <T>(...path: readonly string[]): T => JSON.parse(readFileSync(join(REPOSITORY_ROOT, ...path), 'utf8')) as T;

describe('forbidden text scan', () => {
  it('flags absolute home paths and the private campaign name', () => {
    const hits = findForbiddenText('a.md', 'see ' + FORBIDDEN_PATTERNS[0] + 'someone/x\nok\n');
    expect(hits).toEqual([{ file: 'a.md', line: 1, pattern: FORBIDDEN_PATTERNS[0] }]);
    const secret = ['V', 'igie'].join('');
    expect(FORBIDDEN_PATTERNS).toContain(secret);
    expect(findForbiddenText('b.md', `x\n${secret}\n`)).toHaveLength(1);
  });

  it('returns nothing for clean text', () => {
    expect(findForbiddenText('c.ts', 'const users = 1;\n')).toEqual([]);
  });
});

describe('provider table markers', () => {
  it('matches a provider-native type but not the eager namespace fallbacks', () => {
    const read = (file: string) =>
      file === 'azure.js'
        ? '{type:"microsoft.compute/virtualmachines"}'
        : file === 'gcp.js'
          ? '{type:"compute.googleapis.com/Instance"}'
          : '{"microsoft.compute":"compute","sqladmin":"database"}';
    expect(providerTableHits(['azure.js', 'gcp.js', 'fallbacks.js'], read)).toEqual([
      { file: 'azure.js', provider: 'azure' },
      { file: 'gcp.js', provider: 'gcp' },
    ]);
  });

  it('names one marker per lazily-split provider', () => {
    expect(Object.keys(PROVIDER_TABLE_MARKERS)).toEqual(['azure', 'gcp']);
  });
});

describe('SPDX header check', () => {
  const header = '// SPDX-License-Identifier: MIT';

  it('accepts a header on the first line or right after a shebang', () => {
    expect(hasSpdxHeader(`${header}\nexport {};\n`, 'MIT')).toBe(true);
    expect(hasSpdxHeader(`#!/usr/bin/env node\n${header}\n`, 'MIT')).toBe(true);
  });

  it('rejects a missing, late or different header', () => {
    expect(hasSpdxHeader('export {};\n', 'MIT')).toBe(false);
    expect(hasSpdxHeader(`\n\n${header}\n`, 'MIT')).toBe(false);
    expect(hasSpdxHeader('// SPDX-License-Identifier: Apache-2.0\n', 'MIT')).toBe(false);
    expect(hasSpdxHeader(`${header}\n`, 'Apache-2.0')).toBe(false);
  });

  it('expects MIT everywhere but in the sources that derive from an Apache-2.0 work', () => {
    expect(licenseOf('packages/cloudmap/src/index.ts')).toBe('MIT');
    expect(licenseOf('packages/k8s/src/index.ts')).toBe('MIT');
    expect(licenseOf('packages/k8s/src/relations.ts')).toBe('Apache-2.0');
    expect(licenseOf('packages/aws/src/handlers/ec2-network.ts')).toBe('Apache-2.0');
    expect(licenseOf('packages/cloudmap/src/icons/tier1.generated.ts')).toBe('MIT AND ISC AND Apache-2.0');
  });

  it('lists only derived sources that exist, each saying who it derives from', () => {
    for (const file of DERIVED_SOURCES) {
      expect(headerProblem(file, readFileSync(join(REPOSITORY_ROOT, file), 'utf8')), file).toBeNull();
    }
  });

  it('says which header a source is missing, the origin of a derived one included', () => {
    const [derived = ''] = DERIVED_SOURCES;
    expect(headerProblem('packages/cloudmap/src/index.ts', 'export {};\n')).toContain('// SPDX-License-Identifier: MIT');
    expect(headerProblem(derived, '// SPDX-License-Identifier: MIT\n')).toContain('// SPDX-License-Identifier: Apache-2.0');
    expect(headerProblem(derived, '// SPDX-License-Identifier: Apache-2.0\n\nexport {};\n')).toContain('changed by Mihari; see NOTICE.');
  });

  it('applies to sources, tests, scripts and configs but not to generated or vendored files', () => {
    expect(needsSpdxHeader('packages/cloudmap/src/index.ts')).toBe(true);
    expect(needsSpdxHeader('packages/cli/bin/cloudmap.mjs')).toBe(true);
    expect(needsSpdxHeader('scripts/lib/headers.mjs')).toBe(true);
    expect(needsSpdxHeader('vitest.config.ts')).toBe(true);
    expect(needsSpdxHeader('packages/cloudmap/src/registry/aws-types.json')).toBe(false);
    expect(needsSpdxHeader('packages/cloudmap/dist/index.js')).toBe(false);
    expect(needsSpdxHeader('fixtures/tfstate/x.json')).toBe(false);
    expect(needsSpdxHeader('README.md')).toBe(false);
  });
});

describe('package licences', () => {
  const manifestLicense = (directory: string): unknown => readJson<{ readonly license?: unknown }>(directory, 'package.json').license;

  it('names Apache-2.0 next to MIT only for a package that ships a derived source', () => {
    expect(packageLicense('cloudmap')).toBe('MIT');
    expect(packageLicense('cli')).toBe('MIT');
    expect(packageLicense('k8s')).toBe('MIT AND Apache-2.0');
    expect(packageLicense('aws')).toBe('MIT AND Apache-2.0');
  });

  it('is what every published manifest declares', () => {
    for (const name of WORKSPACE_PACKAGES) expect(manifestLicense(join('packages', name)), name).toBe(packageLicense(name));
    expect(manifestLicense('.')).toBe('MIT');
  });

  it('ships the text of both licences', () => {
    expect(readFileSync(join(REPOSITORY_ROOT, 'LICENSE'), 'utf8')).toMatch(/^MIT License\n/);
    const thirdParties = readFileSync(join(REPOSITORY_ROOT, 'THIRD_PARTY_LICENSES.md'), 'utf8');
    expect(thirdParties).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    expect(thirdParties, 'our own work is under LICENSE').not.toMatch(/Copyright \d+ Mihari/);
  });
});

describe('release group', () => {
  const manifests = WORKSPACE_PACKAGES.map((directory) => ({
    directory,
    ...readJson<{ readonly name: string; readonly version: string; readonly description: string }>('packages', directory, 'package.json'),
  }));

  it('moves every published package together', () => {
    const { fixed } = readJson<{ readonly fixed: readonly (readonly string[])[] }>('.changeset', 'config.json');
    expect(fixed.map((group) => [...group].sort())).toEqual([manifests.map(({ name }) => name).sort()]);
    expect(new Set(manifests.map(({ version }) => version)).size).toBe(1);
  });

  it('deploys the version it publishes, which `pnpm version-packages` does not write in `deploy/`', () => {
    const read = (...path: readonly string[]): string => readFileSync(join(REPOSITORY_ROOT, 'deploy', ...path), 'utf8');
    const defaults = ['aws-lambda', 'aws-ecs'].flatMap((module) =>
      [...read(module, 'variables.tf').matchAll(/variable "((?:agent|aws)_package_version)" \{[^}]*?default +=\s"([^"]+)"/g)].map(
        ([, name, version]) => `${module} ${name ?? ''} ${version ?? ''}`,
      ),
    );
    const args = [...read('aws-ecs', 'Dockerfile').matchAll(/^ARG (CLOUDMAP_\w+_VERSION)=(.+)$/gm)].map(([, name, version]) => `${name ?? ''} ${version ?? ''}`);
    const version = manifests[0]?.version ?? '';
    expect([...defaults, ...args]).toEqual([
      `aws-lambda agent_package_version ${version}`,
      `aws-lambda aws_package_version ${version}`,
      `aws-ecs agent_package_version ${version}`,
      `CLOUDMAP_CLI_VERSION ${version}`,
      `CLOUDMAP_AWS_VERSION ${version}`,
    ]);
  });

  it('says in each package what it is not, and what its version holds', () => {
    for (const { directory, name, version, description } of manifests) {
      expect(description, name).toContain('Not affiliated with AWS Cloud Map.');
      expect(readFileSync(join(REPOSITORY_ROOT, 'packages', directory, 'CHANGELOG.md'), 'utf8'), name).toContain(`\n## ${version}\n`);
    }
  });
});

describe('repository file listing', () => {
  const checkout = mkdtempSync(join(tmpdir(), 'cloudmap-files-'));
  afterEach(() => rmSync(checkout, { recursive: true, force: true }));

  it('lists files, never a link to a directory', () => {
    execFileSync('git', ['init', '--quiet'], { cwd: checkout });
    mkdirSync(join(checkout, 'real'));
    writeFileSync(join(checkout, 'real', 'a.txt'), 'a');
    symlinkSync('real', join(checkout, 'linked-directory'));
    symlinkSync(join('real', 'a.txt'), join(checkout, 'linked-file'));
    expect([...listRepositoryFiles(checkout)].sort()).toEqual(['linked-file', 'real/a.txt']);
  });
});

describe('pack smoke plan', () => {
  it('derives require() and import() checks from the exports map', () => {
    const plan = planSubpathChecks('@mihari/cloudmap', {
      '.': { import: { default: './dist/index.js' }, require: { default: './dist/index.cjs' } },
      './view': { types: './dist/view.d.ts', default: './dist/view.js' },
      './protocol': { node: { import: './dist/p.js', require: './dist/p.cjs' }, default: './dist/p.js' },
      './schema/snapshot.v1.json': './schema/x.json',
      './package.json': './package.json',
    });
    expect(plan.requires).toEqual(['@mihari/cloudmap', '@mihari/cloudmap/protocol']);
    expect(plan.imports).toEqual(['@mihari/cloudmap', '@mihari/cloudmap/view', '@mihari/cloudmap/protocol']);
  });

  it('resolves the artefact of a condition, preferring the nested condition over default', () => {
    const protocol = { types: './p.d.ts', node: { import: './p.node.js', require: './p.node.cjs' }, default: './p.js' };
    expect(resolveTarget(protocol, 'require')).toBe('./p.node.cjs');
    expect(resolveTarget(protocol, 'import')).toBe('./p.node.js');
    expect(resolveTarget({ types: './v.d.ts', default: './v.js' }, 'import')).toBe('./v.js');
    expect(resolveTarget({ import: { types: './i.d.ts', default: './i.js' } }, 'import')).toBe('./i.js');
    expect(resolveTarget({ types: './x.d.ts' }, 'require')).toBeUndefined();
  });
});

describe('type check of the published package', () => {
  it('leaves out every JSON schema, which no `node10` resolution can find', () => {
    const { exports } = readJson<{ readonly exports: Record<string, unknown> }>('packages', 'cloudmap', 'package.json');
    const { excludeEntrypoints } = readJson<{ readonly excludeEntrypoints: readonly string[] }>('.attw.json');
    expect([...excludeEntrypoints].sort()).toEqual(Object.keys(exports).filter((subpath) => subpath.startsWith('./schema/')).sort());
  });
});

describe('exports map agreement', () => {
  const manifest = {
    exports: {
      '.': { import: { types: './dist/index.d.ts', default: './dist/index.js' }, require: { types: './dist/index.d.cts', default: './dist/index.cjs' } },
      './view': { types: './dist/view.d.ts', browser: './dist/view.js', default: './dist/view.js' },
      './protocol': { node: { import: { types: './dist/p.d.ts', default: './dist/p.js' } }, default: { types: './dist/p.d.ts', default: './dist/p.js' } },
      './schema/snapshot.v1.json': './schema/x.json',
      './package.json': './package.json',
    },
    typesVersions: { '*': { view: ['./dist/view.d.ts'] } },
  };

  it('collects every file a value points at, however deeply nested', () => {
    expect(targetsOf('./dist/a.js')).toEqual(['./dist/a.js']);
    expect(targetsOf({ node: { import: './a.js', require: './a.cjs' }, default: './a.js' })).toEqual(['./a.js', './a.cjs', './a.js']);
  });

  it('lists each promised file once, from exports and typesVersions together', () => {
    expect(promisedFiles(manifest)).toEqual([
      './dist/index.cjs',
      './dist/index.d.cts',
      './dist/index.d.ts',
      './dist/index.js',
      './dist/p.d.ts',
      './dist/p.js',
      './dist/view.d.ts',
      './dist/view.js',
      './package.json',
      './schema/x.json',
    ]);
    expect(promisedFiles({})).toEqual([]);
  });

  it('names the typed subpaths a node10 host cannot resolve without typesVersions', () => {
    expect(subpathsNeedingTypesVersions(manifest)).toEqual(['protocol', 'view']);
    expect(subpathsNeedingTypesVersions(manifest).includes('.')).toBe(false);
  });
});

describe('pack isolation policy', () => {
  it('treats every cloud SDK scope as forbidden for an SDK-free consumer', () => {
    expect([...CLOUD_SDK_SCOPES]).toEqual(['@aws-sdk', '@azure', '@google-cloud', '@kubernetes']);
  });

  it('forbids the SDKs and the provider packages to a CLI-only consumer', () => {
    expect([...CLI_ONLY_FORBIDDEN_PACKAGES]).toEqual([
      '@aws-icons',
      '@aws-sdk',
      '@azure',
      '@google-cloud',
      '@kubernetes',
      '@mihari/cloudmap-aws',
      '@mihari/cloudmap-azure',
      '@mihari/cloudmap-gcp',
      '@mihari/cloudmap-k8s',
    ]);
  });

  it('has a lockfile importer for every workspace package', () => {
    // WHY THIS EXISTS. Two hand-offs asked for a `pnpm install`
    // "because the lockfile does not contain the new packages". It does — and a
    // false "you must do this" instruction is worse than none, because the next
    // person spends the install and still does not know whether it was needed.
    // This asserts the fact instead of restating it in prose that can rot.
    const root = fileURLToPath(new URL('../', import.meta.url));
    const packagesDir = join(root, 'packages');
    const workspaceDirs = readdirSync(packagesDir)
      .filter((entry) => existsSync(join(packagesDir, entry, 'package.json')))
      .map((entry) => `packages/${entry}`)
      .sort();

    const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
    const importersBlock = lock.slice(lock.indexOf('\nimporters:')).split(/\n(?=[A-Za-z])/)[1] ?? '';
    const importers = [...importersBlock.matchAll(/^ {2}([^\s:]+):$/gm)].map((match) => match[1] as string);

    expect(importers).toContain('.');
    for (const directory of workspaceDirs) expect(importers, `${directory} has no lockfile importer`).toContain(directory);
  });

  it('names every provider package the workspace actually ships', () => {
    // WHY THIS IS DERIVED. `@mihari/cloudmap-gcp` shipped while PROVIDER_PACKAGES
    // still listed three names, so the pack smoke never asserted a CLI-only or a
    // core-only install was free of it. A literal that nothing compares against
    // the workspace is a promise that quietly stops covering what it names.
    const packagesDir = fileURLToPath(new URL('../packages/', import.meta.url));
    const shipped = readdirSync(packagesDir)
      .flatMap((entry) => {
        const manifest = join(packagesDir, entry, 'package.json');
        if (!existsSync(manifest)) return [];
        return [(JSON.parse(readFileSync(manifest, 'utf8')) as { readonly name: string }).name];
      })
      // The core engine and the CLI are the consumers; everything else is a provider.
      .filter((name) => name !== '@mihari/cloudmap' && name !== '@mihari/cloudmap-cli')
      .sort();

    expect([...PROVIDER_PACKAGES]).toEqual(shipped);
  });

  it('describes a core-only and a CLI-only consumer, each forbidding both SDKs', () => {
    const ids = CONSUMER_ISOLATION_POLICIES.map((policy) => policy.id);
    expect(ids).toContain('core-only');
    expect(ids).toContain('cli-only');
    for (const policy of CONSUMER_ISOLATION_POLICIES) {
      if (policy.id === 'everything') continue;
      for (const scope of CLOUD_SDK_SCOPES) expect(policy.forbids).toContain(scope);
    }
    const coreOnly = CONSUMER_ISOLATION_POLICIES.find((policy) => policy.id === 'core-only');
    expect(coreOnly?.installs).toEqual(['@mihari/cloudmap']);
    const cliOnly = CONSUMER_ISOLATION_POLICIES.find((policy) => policy.id === 'cli-only');
    expect(cliOnly?.installs).toEqual(['@mihari/cloudmap-cli']);
  });

  it('keeps vendor artwork forbidden even in the consumer that installs every package', () => {
    const everything = CONSUMER_ISOLATION_POLICIES.find((policy) => policy.id === 'everything');
    expect(everything?.forbids).toEqual(['@aws-icons']);
  });

  it('reports the forbidden packages an installed tree actually contains, in order', () => {
    const installed = new Set(['@kubernetes', '@mihari/cloudmap-aws']);
    expect(forbiddenPresent(CLI_ONLY_FORBIDDEN_PACKAGES, (name) => installed.has(name))).toEqual([
      '@kubernetes',
      '@mihari/cloudmap-aws',
    ]);
    expect(forbiddenPresent(CLI_ONLY_FORBIDDEN_PACKAGES, () => false)).toEqual([]);
  });

  it('finds cloud SDK packages declared in any dependency field of a manifest', () => {
    expect(
      declaredCloudDependencies({
        dependencies: { '@mihari/cloudmap': 'workspace:*', '@aws-sdk/client-ec2': '3.0.0' },
        peerDependencies: { '@kubernetes/client-node': '2.0.0' },
        optionalDependencies: { '@resvg/resvg-js': '2.6.2' },
      }),
    ).toEqual(['@aws-sdk/client-ec2', '@kubernetes/client-node']);
  });

  it('leaves out an optional peer, which installing the package never brings', () => {
    expect(
      declaredCloudDependencies({
        peerDependencies: { '@aws-sdk/client-pricing': '3.0.0', '@aws-sdk/client-ec2': '3.0.0' },
        peerDependenciesMeta: { '@aws-sdk/client-pricing': { optional: true } },
      }),
    ).toEqual(['@aws-sdk/client-ec2']);
  });

  it('agrees with every manifest about which packages bring a cloud SDK', () => {
    for (const directory of WORKSPACE_PACKAGES) {
      const manifest = readJson<Record<string, unknown> & { readonly name: string }>('packages', directory, 'package.json');
      expect(declaredCloudDependencies(manifest).length === 0, manifest.name).toBe(SDK_FREE_PACKAGES.includes(manifest.name));
    }
  });

  it('finds nothing in an SDK-free manifest, including one with no dependency field at all', () => {
    expect(declaredCloudDependencies({ dependencies: { zod: '4.5.4' } })).toEqual([]);
    expect(declaredCloudDependencies({})).toEqual([]);
  });
});

// Reads real build output, so it only runs after `pnpm -r build`.
describe.skipIf(!existsSync(fileURLToPath(new URL('../packages/cloudmap/dist/view.js', import.meta.url))))('esm closure', () => {
  const dist = fileURLToPath(new URL('../packages/cloudmap/dist/', import.meta.url));

  it('walks the entry and every chunk it imports', () => {
    const closure = moduleClosure(join(dist, 'view.js'));
    expect(closure.length).toBeGreaterThan(1);
    expect(closure).toContain(join(dist, 'view.js'));
    expect(new Set(closure).size).toBe(closure.length);
  });

  it('unions two closures and returns paths relative to the given directory', () => {
    const files = closureFiles(dist, [join(dist, 'view.js'), join(dist, 'render.js')]);
    expect(files).toContain('view.js');
    expect(files).toContain('render.js');
    expect(files.every((file) => !file.startsWith('/'))).toBe(true);
    const alone = closureFiles(dist, [join(dist, 'view.js')]);
    expect(files.length).toBeGreaterThanOrEqual(alone.length);
  });

  /**
   * THE DELIVERABLE OF THE LAZY PROVIDER SPLIT.
   *
   * `./view` + `./render` is what a map viewer downloads, and it is budgeted. The
   * Azure and Google Cloud type tables are 5.5 kB gzip of rows that only the async
   * `layout()` path ever reads, so they are loaded on demand. Nothing in the source
   * says so loudly enough to survive a refactor: one `import` of the registry barrel
   * from a module the viewer reaches puts both tables back, silently, and the next
   * person would only find out from the budget. This asserts it over the emitted
   * bytes — the same closure the budget weighs.
   */
  it('keeps the lazily-split provider tables out of the ./view + ./render closure', () => {
    const files = closureFiles(dist, distEntries(dist, ['view.js', 'render.js']));
    const hits = providerTableHits(files.map((file) => join(dist, file)), (file) => readFileSync(file, 'utf8'));
    expect(hits.map((hit) => `${relative(dist, hit.file)} carries the ${hit.provider} table`)).toEqual([]);
  });
});

describe('prepack file sync', () => {
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const script = join(rootDir, 'scripts', 'sync-legal.mjs');
  let scratch: string | undefined;

  afterEach(() => {
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
    scratch = undefined;
  });

  /** Runs sync-legal.mjs with `files` as the fake package's file list. */
  const sync = (files: readonly string[]): readonly string[] => {
    scratch = mkdtempSync(join(tmpdir(), 'cloudmap-prepack-'));
    mkdirSync(scratch, { recursive: true });
    writeFileSync(join(scratch, 'package.json'), JSON.stringify({ name: 'fake', files }), 'utf8');
    execFileSync(process.execPath, [script], { cwd: scratch, stdio: 'pipe' });
    return ['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.md', 'tools.manifest.json'].filter((file) =>
      existsSync(join(scratch ?? '', file)),
    );
  };

  it('always copies the legal files and never the opt-in ones by default', () => {
    expect(sync(['dist'])).toEqual(['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.md']);
  });

  it('copies tools.manifest.json for a package that lists it in files', () => {
    expect(sync(['dist', 'tools.manifest.json'])).toContain('tools.manifest.json');
  });

  it('is what the CLI asks for, so doctor finds its manifest in the published tarball', () => {
    const manifest = JSON.parse(readFileSync(join(rootDir, 'packages', 'cli', 'package.json'), 'utf8')) as {
      readonly files: readonly string[];
    };
    expect(manifest.files).toContain('tools.manifest.json');
    expect(existsSync(join(rootDir, 'tools.manifest.json'))).toBe(true);
  });
});

describe('CI workflow', () => {
  const workflows = join(REPOSITORY_ROOT, '.github', 'workflows');
  const ci = readFileSync(join(workflows, 'ci.yml'), 'utf8');

  it('runs every job on a runner image named by its version', () => {
    const runners = readdirSync(workflows).flatMap((file) =>
      [...readFileSync(join(workflows, file), 'utf8').matchAll(/^ +runs-on: (.+)$/gm)].map(([, image]) => `${file}: ${image}`),
    );
    expect(runners.length).toBeGreaterThan(0);
    for (const runner of runners) expect(runner).toMatch(/: ubuntu-\d{2}\.\d{2}$/);
  });

  it('checks every package on the oldest Node it accepts', () => {
    const accepted = ['.', ...WORKSPACE_PACKAGES.map((name) => join('packages', name))].map(
      (directory) => readJson<{ readonly engines: { readonly node: string } }>(directory, 'package.json').engines.node,
    );
    const oldest = [...ci.matchAll(/^ +node: \["([^"]+)"/gm)].map(([, version]) => `>=${version}`);
    expect(oldest.length).toBeGreaterThan(0);
    expect(new Set([...accepted, ...oldest])).toEqual(new Set(oldest.slice(0, 1)));
  });

  it('validates every .drawio golden against the mxfile schema with xmllint (06 P3-PKG-1 "Tests first")', () => {
    expect(ci).toContain('xmllint --noout --schema fixtures/drawio/mxfile.xsd fixtures/golden/render/*.drawio');
    expect(ci).toContain('libxml2-utils');
  });
});
