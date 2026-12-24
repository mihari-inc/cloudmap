// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));
const WORKFLOWS = join(REPOSITORY_ROOT, '.github', 'workflows');
const readWorkflow = (name: string): string => readFileSync(join(WORKFLOWS, name), 'utf8');

const release = readWorkflow('release.yml');

/** The text of one job, from its key to the next key of the same depth. */
const jobOf = (name: string): string => {
  const [, afterKey] = release.split(`\n  ${name}:\n`);
  if (afterKey === undefined) throw new Error(`release.yml has no job "${name}"`);
  return afterKey.split(/\n {2}[a-z][a-z-]*:\n/)[0] ?? '';
};

/** The shell script of one step, as the runner gets it. */
const scriptOf = (job: string, step: string): string => {
  const [, afterName] = jobOf(job).split(`- name: ${step}\n`);
  const [, block] = (afterName ?? '').split(' run: |\n');
  if (block === undefined) throw new Error(`the job "${job}" has no script in a step "${step}"`);
  const lines = block.split('\n');
  const end = lines.findIndex((line) => line !== '' && !line.startsWith(' '.repeat(10)));
  return (end === -1 ? lines : lines.slice(0, end)).map((line) => line.slice(10)).join('\n');
};

describe('release workflow', () => {
  let temporaryDirectory: string;
  beforeEach(() => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'cloudmap-release-'));
  });
  afterEach(() => rmSync(temporaryDirectory, { recursive: true, force: true }));

  const runScript = (script: string, cwd: string, env: Readonly<Record<string, string>>): void => {
    execFileSync('bash', ['-e', '-c', script], {
      cwd,
      env: { PATH: process.env['PATH'], GITHUB_OUTPUT: join(temporaryDirectory, 'output'), GITHUB_STEP_SUMMARY: join(temporaryDirectory, 'summary'), ...env },
    });
  };

  /** What a step writes to `$GITHUB_OUTPUT`. */
  const outputOf = (script: string, cwd: string, env: Readonly<Record<string, string>> = {}): string => {
    runScript(script, cwd, env);
    return readFileSync(join(temporaryDirectory, 'output'), 'utf8');
  };

  /** Puts a command on the path of the next script, which writes down how it is called. */
  const stub = (name: string, body: string): void => {
    mkdirSync(join(temporaryDirectory, 'bin'), { recursive: true });
    writeFileSync(join(temporaryDirectory, 'bin', name), `#!/bin/sh\necho "${name} $*" >> "${join(temporaryDirectory, 'calls')}"\n${body}\n`, { mode: 0o755 });
  };

  /** The stubbed commands a script calls, in order. */
  const callsOf = (script: string, env: Readonly<Record<string, string>>): readonly string[] => {
    writeFileSync(join(temporaryDirectory, 'calls'), '');
    runScript(script, temporaryDirectory, { PATH: `${join(temporaryDirectory, 'bin')}:${process.env['PATH'] ?? ''}`, ...env });
    return readFileSync(join(temporaryDirectory, 'calls'), 'utf8').trim().split('\n');
  };

  it('publishes a commit only once every check of CI passed on it', () => {
    expect(readWorkflow('ci.yml')).toMatch(/^on:\n {2}pull_request:\n {2}workflow_call:\n/m);
    expect(jobOf('ci')).toContain('uses: ./.github/workflows/ci.yml');
    for (const job of ['release', 'agent-image']) expect(jobOf(job), job).toContain('needs: [ci, versions]');
  });

  it('counts the pending changesets, and nothing else', () => {
    const count = scriptOf('versions', 'are the versions settled?');
    expect(() => outputOf(count, temporaryDirectory), 'a checkout without changesets proves nothing').toThrow();
    mkdirSync(join(temporaryDirectory, '.changeset'));
    writeFileSync(join(temporaryDirectory, '.changeset', 'README.md'), '# Changesets\n');
    writeFileSync(join(temporaryDirectory, '.changeset', 'config.json'), '{}');
    expect(outputOf(count, temporaryDirectory)).toBe('pending=0\n');
    writeFileSync(join(temporaryDirectory, '.changeset', 'brave-lions-jump.md'), '---\n---\n');
    expect(outputOf(count, temporaryDirectory)).toBe('pending=0\npending=1\n');
  });

  it('publishes neither the packages nor the image while a changeset is pending', () => {
    expect(jobOf('release')).toContain("steps.npm.outputs.has_token == 'true' && needs.versions.outputs.pending == '0'");
    const target = scriptOf('agent-image', 'the version, and whether it may be published');
    const output = outputOf(target, REPOSITORY_ROOT, { PUBLISH: 'true', PENDING: '2', IMAGE: 'ghcr.io/example/cloudmap' });
    expect(output).toContain('reason=2 changeset(s) are pending');
    expect(output).not.toContain('publish=true');
  });

  it('publishes a version as one tag, with the notes of every package', () => {
    const publish = scriptOf('release', 'publish');
    const changelog = (name: string, body: string): string => `# ${name}\n\n## 0.2.0\n\n${body}\n\n## 0.1.0\n\nOlder.\n`;
    for (const name of ['cli', 'k8s']) {
      mkdirSync(join(temporaryDirectory, 'packages', name), { recursive: true });
      writeFileSync(join(temporaryDirectory, 'packages', name, 'package.json'), '{ "version": "0.2.0" }');
      writeFileSync(join(temporaryDirectory, 'packages', name, 'CHANGELOG.md'), changelog(name, `What ${name} gained.`));
    }
    stub('pnpm', '');
    stub('gh', 'case "$*" in "release view"*) exit 1 ;; esac');
    expect(callsOf(publish, { GITHUB_SHA: 'abc' })).toEqual([
      'pnpm release',
      'gh release view v0.2.0',
      'gh release create v0.2.0 --target abc --title v0.2.0 --notes-file release-notes.md',
    ]);
    const notes = readFileSync(join(temporaryDirectory, 'release-notes.md'), 'utf8');
    expect(notes).toMatch(/^## cli\n\nWhat cli gained\.\n\n## k8s\n\nWhat k8s gained\.\n/);
    expect(notes).not.toContain('Older.');

    stub('gh', '');
    expect(callsOf(publish, { GITHUB_SHA: 'abc' })).toEqual(['pnpm release', 'gh release view v0.2.0']);
  });

  it('attaches the Lambda zip to a release whose notes lack it, whichever run cut that release', () => {
    const attach = scriptOf('agent-artefact', 'attach it to the release');
    writeFileSync(join(temporaryDirectory, 'artefact-notes.md'), '### Lambda agent artefact\n\nsha256\n');
    const attachedTo = (body: string): readonly string[] => {
      stub('gh', `case "$*" in *body*) printf '${body}\\n' ;; esac`);
      return callsOf(attach, { VERSION: '0.1.0' });
    };
    expect(attachedTo('First public release.')).toContain('gh release upload v0.1.0 dist-artefacts/* --clobber');
    expect(readFileSync(join(temporaryDirectory, 'release-body.md'), 'utf8')).toBe('First public release.\n\n### Lambda agent artefact\n\nsha256\n');
    const touched = (body: string): readonly string[] => attachedTo(body).filter((call) => !call.startsWith('gh release view'));
    expect(touched('### Lambda agent artefact')).toEqual([]);
    expect(touched('Edited on GitHub.\\r\n### Lambda agent artefact\\r')).toEqual([]);

    stub('gh', 'case "$*" in *body*) exit 1 ;; esac');
    expect(() => callsOf(attach, { VERSION: '0.1.0' }), 'notes GitHub did not give are not empty notes').toThrow();
    expect(readFileSync(join(temporaryDirectory, 'calls'), 'utf8')).not.toMatch(/upload|edit/);
  });

  it('attaches no zip built from a commit the version does not name', () => {
    expect(jobOf('agent-artefact')).toContain('needs: [release, versions]');
    expect(jobOf('agent-artefact')).toContain(
      "- name: attach it to the release\n        if: steps.target.outputs.packageable == 'true' && needs.versions.outputs.pending == '0'\n",
    );
  });

  it('gives no bucket the files of a commit the version does not name', () => {
    expect(jobOf('publish-agent-bucket')).toContain("needs: [agent-artefact, versions]\n    if: needs.versions.outputs.pending == '0'\n");
  });

  it('runs only actions pinned by commit, in the jobs that publish and in those that fill their cache', () => {
    for (const name of readdirSync(WORKFLOWS)) {
      const actions = [...readWorkflow(name).matchAll(/^ +(?:- )?uses: (\S+)/gm)].map(([, action]) => action);
      expect(actions, name).not.toHaveLength(0);
      expect(actions.filter((action) => !/^\.\/|@[0-9a-f]{40}$/.test(action ?? '')), name).toEqual([]);
    }
  });

  it('lets the upload action read a folder whose name starts with a dot', () => {
    const uploads = readdirSync(WORKFLOWS)
      .flatMap((name) => readWorkflow(name).split(/\n {6}- /))
      .filter((step) => step.includes('uses: actions/upload-artifact@'));
    expect(uploads).not.toHaveLength(0);
    expect(uploads.filter((step) => /[\s"'/]\.\w/.test(step) && !/^ +include-hidden-files: true$/m.test(step))).toEqual([]);
  });

  it('touches GitHub Pages only while the playground is switched on', () => {
    const steps = readWorkflow('playground.yml').split(/\n {6}- /).filter((step) => /uses: actions\/\S*pages/.test(step));
    expect(steps).toHaveLength(3);
    for (const step of steps) expect(step).toContain("if: vars.CLOUDMAP_PUBLISH_PLAYGROUND == 'true'");
  });

  it('never opens a version pull request on the mirror', () => {
    expect(release).not.toContain('pull-requests: write');
    expect(release).not.toContain('changesets/action');
  });
});
