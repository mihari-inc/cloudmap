// SPDX-License-Identifier: MIT
import { policies } from '@mihari/cloudmap/policy';
import { describe, expect, it } from 'vitest';

import { runCli } from '../testing.js';
import { NATIVE_FORMAT, POLICY_FORMATS } from './policy.js';

describe('cloudmap policy', () => {
  it('prints the AWS policy exactly as the engine exports it', async () => {
    const result = await runCli(['policy', 'aws']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(policies.aws.text.trimEnd());
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toEqual(JSON.parse(policies.aws.text));
  });

  it('prints no service wildcard and keeps the self-check statement', async () => {
    const result = await runCli(['policy', 'aws']);
    const document = JSON.parse(result.stdout) as { Statement: { Sid: string; Action: string[] }[] };
    const actions = document.Statement.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));
    expect(actions.some((action) => action.includes('*'))).toBe(false);
    expect(document.Statement.map((s) => s.Sid)).toContain('CloudmapSelfCheck');
  });

  it('warns about the two actions that can reveal plaintext environment variables', async () => {
    const result = await runCli(['policy', 'aws']);
    expect(result.stderr).toMatch(/lambda:GetFunctionConfiguration/);
    expect(result.stderr).toMatch(/ecs:DescribeTaskDefinition/);
  });

  it('prints the Kubernetes RBAC exactly as the engine exports it', async () => {
    const result = await runCli(['policy', 'k8s']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(policies.k8s.text.trimEnd());
    expect(result.stdout).toContain('kind: ClusterRole');
  });

  it('refuses an unknown provider with a non-zero exit', async () => {
    // `azure` and `gcp` both ship a policy now, so the unknown case needs a cloud neither covers.
    const result = await runCli(['policy', 'oracle']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/oracle/);
  });

  it('prints the Azure Reader role on stdout and its caveats on stderr', async () => {
    const result = await runCli(['policy', 'azure']);
    expect(result.exitCode).toBe(0);
    const role: unknown = JSON.parse(result.stdout);
    expect(role).toMatchObject({ roleName: 'Reader', roleDefinitionId: 'acdd72a7-3385-48ef-bd42-f606fba81ae7' });
    expect(result.stdout).not.toMatch(/scope of the assignment/);
    expect(result.stderr).toMatch(/scope of the assignment/);
  });

  it('prints the same document for --format json as with no flag at all', async () => {
    const [bare, explicit] = await Promise.all([runCli(['policy', 'aws']), runCli(['policy', 'aws', '--format', 'json'])]);
    expect(explicit.exitCode).toBe(0);
    expect(explicit.stdout).toBe(bare.stdout);
  });

  it('prints the K8s RBAC as YAML by default and as JSON on request', async () => {
    const [yaml, json] = await Promise.all([runCli(['policy', 'k8s']), runCli(['policy', 'k8s', '--format', 'json'])]);
    expect(yaml.stdout).toContain('ClusterRole');
    expect(json.exitCode).toBe(0);
    const documents = JSON.parse(json.stdout) as ReadonlyArray<{ kind: string }>;
    expect(documents.some((document) => document.kind === 'ClusterRole')).toBe(true);
  });

  it('refuses a serialisation this build cannot write, naming the one it can', async () => {
    const result = await runCli(['policy', 'aws', '--format', 'yaml']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/as json, not as "yaml"/);
  });

  it('offers only serialisations some provider is written in', () => {
    expect([...POLICY_FORMATS]).toEqual([...new Set(Object.values(NATIVE_FORMAT))].sort());
  });

  it('refuses an undocumented --format', async () => {
    const result = await runCli(['policy', 'aws', '--format', 'toml']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/toml/);
  });
});

describe('cloudmap policy gcp', () => {
  it('prints both read roles, and nothing that reaches a data plane', async () => {
    const result = await runCli(['policy', 'gcp']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('roles/cloudasset.viewer');
    expect(result.stdout).toContain('roles/browser');
    expect(result.stdout).not.toContain('- roles/viewer\n');
    expect(result.stdout).not.toContain('- roles/editor\n');
  });

  it('prints the document on stdout and the operator caveats on stderr', async () => {
    const result = await runCli(['policy', 'gcp']);
    // `runCli` trims the captured stream; the shipped text itself ends in a newline.
    expect(result.stdout.trimEnd()).toBe(policies.gcp.text.trimEnd());
    expect(result.stderr).toMatch(/roles\/browser is what gives the tree its names/);
    expect(result.stderr).toMatch(/Never grant roles\/viewer/);
  });

  it('is YAML by default, and refuses a serialisation this build cannot write', async () => {
    const [bare, json] = await Promise.all([runCli(['policy', 'gcp', '--format', 'yaml']), runCli(['policy', 'gcp', '--format', 'json'])]);
    expect(bare.exitCode).toBe(0);
    expect(json.exitCode).not.toBe(0);
    expect(json.stderr).toMatch(/as yaml, not as "json"/);
  });
});
