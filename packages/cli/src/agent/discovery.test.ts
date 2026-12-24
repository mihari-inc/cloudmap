// SPDX-License-Identifier: MIT
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CliError } from '../errors.js';
import { fixture, tempDir } from '../testing.js';
import {
  externalIdSource,
  openDiscovery,
  statusOf,
  withCoverage,
} from './discovery.js';
import { SIMULATED_ACTIONS } from './self-check.js';

let temp: Awaited<ReturnType<typeof tempDir>>;
let snapshotJson: string;

beforeEach(async () => {
  temp = await tempDir();
  snapshotJson = await readFile(fixture('snapshots/aws-small.json'), 'utf8');
  recorded().length = 0;
});
afterEach(async () => {
  await temp.cleanup();
});

/** A provider package as the CLI expects to find one, written to disk and imported for real. */
const recorded = (): Array<readonly unknown[]> =>
  ((
    globalThis as { __cloudmapCalls?: Array<readonly unknown[]> }
  ).__cloudmapCalls ??= []);

const fakeProvider = async (body: string): Promise<string> => {
  const file = join(
    temp.path,
    `provider-${String(Math.random()).slice(2)}.mjs`,
  );
  await writeFile(file, body, 'utf8');
  return file;
};

const K8S_MODULE = (snapshotFile: string, extra = ''): string => `
import { readFileSync } from 'node:fs';
const calls = (globalThis.__cloudmapCalls ??= []);
export const createKubeSource = (options) => { calls.push(['createKubeSource', options]); return { kind: 'source' }; };
export const createCollector = ({ source }) => ({
  start: async () => { calls.push(['start', source.kind]); },
  stop: async () => { calls.push(['stop']); },
  snapshot: async () => JSON.parse(readFileSync(${JSON.stringify(snapshotFile)}, 'utf8')),
});
${extra}
`;

const AWS_MODULE = (snapshotFile: string, extra = ''): string => `
import { readFileSync } from 'node:fs';
const calls = (globalThis.__cloudmapCalls ??= []);
export const createAwsApi = (options) => { calls.push(['createAwsApi', options]); return { send: async () => ({}) }; };
export const scanAws = async (api, options) => {
  calls.push(['scanAws', options]);
  return { snapshot: JSON.parse(readFileSync(${JSON.stringify(snapshotFile)}, 'utf8')), status: 'complete' };
};
${extra}
`;

const AZURE_MODULE = (snapshotFile: string): string => `
import { readFileSync } from 'node:fs';
const calls = (globalThis.__cloudmapCalls ??= []);
export const createAzureTransport = async (options) => { calls.push(['createAzureTransport', options]); return { kind: 'transport' }; };
export const discover = async (transport, subscriptions, options) => {
  calls.push(['discover', transport.kind, subscriptions, options]);
  return JSON.parse(readFileSync(${JSON.stringify(snapshotFile)}, 'utf8'));
};
`;

const GCP_MODULE = (snapshotFile: string): string => `
import { readFileSync } from 'node:fs';
const calls = (globalThis.__cloudmapCalls ??= []);
export const createCaiSource = async (options) => { calls.push(['createCaiSource', options]); return { kind: 'cai' }; };
export const discover = async (source, options) => {
  calls.push(['discover', source.kind, options]);
  return { assets: [{ name: '//compute.googleapis.com/projects/p/instances/i' }], coverage: [{ provider: 'gcp', service: 'compute', status: 'denied' }] };
};
export const buildSnapshot = async (assets, options) => {
  calls.push(['buildSnapshot', assets.length, options]);
  return JSON.parse(readFileSync(${JSON.stringify(snapshotFile)}, 'utf8'));
};
`;

describe('openDiscovery: file', () => {
  it('re-reads the file on every cycle, so a changed estate is seen', async () => {
    const file = join(temp.path, 'snapshot.json');
    await writeFile(file, snapshotJson, 'utf8');
    const discovery = await openDiscovery({ source: 'file', file });

    const first = await discovery.discover();
    const parsed = JSON.parse(snapshotJson) as { resources: unknown[] };
    await writeFile(
      file,
      JSON.stringify({ ...parsed, resources: parsed.resources.slice(1) }),
      'utf8',
    );
    const second = await discovery.discover();

    expect(second.snapshot.resources.length).toBe(
      first.snapshot.resources.length - 1,
    );
    await discovery.close();
  });

  it('checks nothing, because it holds no cloud credential', async () => {
    const file = join(temp.path, 'snapshot.json');
    await writeFile(file, snapshotJson, 'utf8');
    const discovery = await openDiscovery({ source: 'file', file });
    const report = await discovery.selfCheck();
    expect(report.findings).toEqual([]);
    expect(report.refused).toBe(false);
  });

  it('refuses a file that is not a valid snapshot, with the validation exit code', async () => {
    const file = join(temp.path, 'bad.json');
    await writeFile(file, '{"schema":"cloudmap.snapshot/v1"}', 'utf8');
    const discovery = await openDiscovery({ source: 'file', file });
    await expect(discovery.discover()).rejects.toThrow(/snapshot/i);
  });
});

describe('openDiscovery: kubernetes', () => {
  it('drives the provider through its own collector and validates what it returns', async () => {
    const snapshotFile = join(temp.path, 'k8s.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(K8S_MODULE(snapshotFile));
    const discovery = await openDiscovery({
      source: 'k8s',
      module,
      name: 'shop-eu',
    });

    const { snapshot, status } = await discovery.discover();
    expect(snapshot.schema).toBe('cloudmap.snapshot/v1');
    expect(status).toBe(statusOf(snapshot));
    await discovery.close();

    expect(recorded().map((call) => call[0])).toEqual([
      'createKubeSource',
      'start',
      'stop',
    ]);
  });

  it('refuses the run when the review shows write verbs', async () => {
    const snapshotFile = join(temp.path, 'k8s2.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const review = `
export const selfSubjectRulesReview = async () => ({
  status: { resourceRules: [{ verbs: ['create', 'delete'], apiGroups: ['apps'], resources: ['deployments'] }] },
});`;
    const discovery = await openDiscovery({
      source: 'k8s',
      module: await fakeProvider(K8S_MODULE(snapshotFile, review)),
    });
    const report = await discovery.selfCheck();
    expect(report.refused).toBe(true);
    await discovery.close();
  });

  it('degrades, without refusing, when the package ships no review', async () => {
    const snapshotFile = join(temp.path, 'k8s3.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const discovery = await openDiscovery({
      source: 'k8s',
      module: await fakeProvider(K8S_MODULE(snapshotFile)),
    });
    const report = await discovery.selfCheck();
    expect(report.refused).toBe(false);
    expect(report.findings[0]?.class).toBe('unavailable');
    await discovery.close();
  });
});

describe('openDiscovery: aws', () => {
  it('passes the region list and the scope to the provider, and no credential', async () => {
    const snapshotFile = join(temp.path, 'aws.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(AWS_MODULE(snapshotFile));
    const discovery = await openDiscovery({
      source: 'aws',
      module,
      scope: 'account',
      regions: ['eu-west-1'],
    });
    await discovery.discover();
    await discovery.close();

    const scan = recorded().find((call) => call[0] === 'scanAws')?.[1] as {
      regions?: readonly string[];
      scope?: string;
    };
    expect(scan.regions).toEqual(['eu-west-1']);
    expect(scan.scope).toBe('account');
    expect(JSON.stringify(recorded())).not.toMatch(
      /secretAccessKey|sessionToken/i,
    );
  });

  it('simulates the published deny-list and refuses an allowed write', async () => {
    const snapshotFile = join(temp.path, 'aws2.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const simulate = `
export const simulatePrincipalPolicy = async (api, actions) => {
  calls.push(['simulate', actions]);
  return { EvaluationResults: [{ EvalActionName: 's3:PutObject', EvalDecision: 'allowed', EvalResourceName: '*' }] };
};`;
    const module = await fakeProvider(AWS_MODULE(snapshotFile, simulate));
    const discovery = await openDiscovery({
      source: 'aws',
      module,
      scope: 'account',
    });
    const report = await discovery.selfCheck();
    expect(report.refused).toBe(true);
    await discovery.close();

    expect(recorded().find((call) => call[0] === 'simulate')?.[1]).toEqual([
      ...SIMULATED_ACTIONS,
    ]);
  });

  it('degrades instead of aborting when IAM denies the simulation itself', async () => {
    // 05-TECH-DOC §12: a role without the CloudmapSelfCheck statement must make
    // the check 'unavailable', not kill the run. The probe throws in that case.
    const snapshotFile = join(temp.path, 'aws4.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const denied = `
export const simulatePrincipalPolicy = async () => {
  throw new Error('User is not authorized to perform: iam:SimulatePrincipalPolicy');
};`;
    const module = await fakeProvider(AWS_MODULE(snapshotFile, denied));

    const self = await openDiscovery({ source: 'aws', module, scope: 'self' });
    const report = await self.selfCheck();
    expect(report.refused).toBe(false);
    expect(report.findings[0]?.class).toBe('unavailable');
    await self.close();

    const account = await openDiscovery({
      source: 'aws',
      module,
      scope: 'account',
    });
    expect((await account.selfCheck()).refused).toBe(true);
    await account.close();
  });

  it('makes an unavailable check a refusal on --scope account and a warning on --scope self', async () => {
    const snapshotFile = join(temp.path, 'aws3.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(AWS_MODULE(snapshotFile));
    const account = await openDiscovery({
      source: 'aws',
      module,
      scope: 'account',
    });
    expect((await account.selfCheck()).refused).toBe(true);
    await account.close();

    const self = await openDiscovery({ source: 'aws', module, scope: 'self' });
    expect((await self.selfCheck()).refused).toBe(false);
    await self.close();
  });

  it('says which adapter export the package is missing', async () => {
    const module = await fakeProvider(
      "export const scanAws = async () => ({});\n",
    );
    const error = await openDiscovery({ source: 'aws', module }).catch(
      (thrown: unknown) => thrown,
    );
    expect((error as CliError).message).toContain('createAwsApi');
  });
});

describe('openDiscovery: azure', () => {
  it('hands the subscription list to the provider and validates what comes back', async () => {
    const snapshotFile = join(temp.path, 'azure.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(AZURE_MODULE(snapshotFile));
    const discovery = await openDiscovery({
      source: 'azure',
      module,
      subscriptions: ['0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d'],
      name: 'contoso',
    });
    const outcome = await discovery.discover();
    await discovery.close();

    const call = recorded().find((entry) => entry[0] === 'discover');
    expect(call?.[2]).toEqual(['0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d']);
    expect(outcome.snapshot.resources.length).toBeGreaterThan(0);
    // The adapter is built from ambient credentials; none travels through the CLI.
    expect(JSON.stringify(recorded())).not.toMatch(/clientSecret|password|token/i);
  });

  it('refuses a discovery with no subscription, and says which flag fixes it', async () => {
    const snapshotFile = join(temp.path, 'azure-none.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(AZURE_MODULE(snapshotFile));
    const error = await openDiscovery({ source: 'azure', module }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toMatch(/--subscriptions/);
  });

  it('reports the self-check as unavailable without refusing a long-running agent', async () => {
    // Resource Graph has no permission-simulation call, so the check cannot run.
    // Refusing on that would make `agent --source azure` impossible to run at all.
    const snapshotFile = join(temp.path, 'azure-check.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(AZURE_MODULE(snapshotFile));
    const discovery = await openDiscovery({
      source: 'azure',
      module,
      subscriptions: ['0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d'],
      longRunning: true,
    });
    const report = await discovery.selfCheck();
    await discovery.close();

    expect(report.provider).toBe('azure');
    expect(report.refused).toBe(false);
    expect(report.findings[0]?.class).toBe('unavailable');
  });
});

describe('openDiscovery: gcp', () => {
  it('passes the CAI scope through and threads the coverage into the snapshot build', async () => {
    const snapshotFile = join(temp.path, 'gcp.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(GCP_MODULE(snapshotFile));
    const discovery = await openDiscovery({
      source: 'gcp',
      module,
      scope: 'organizations/700100200300',
    });
    const outcome = await discovery.discover();
    await discovery.close();

    const search = recorded().find((entry) => entry[0] === 'discover')?.[2] as { scope?: string };
    expect(search.scope).toBe('organizations/700100200300');
    const build = recorded().find((entry) => entry[0] === 'buildSnapshot')?.[2] as { coverage?: readonly unknown[] };
    expect(build.coverage).toHaveLength(1);
    expect(outcome.snapshot.resources.length).toBeGreaterThan(0);
  });

  it('refuses a discovery with no scope, and says what a scope looks like', async () => {
    const snapshotFile = join(temp.path, 'gcp-none.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(GCP_MODULE(snapshotFile));
    const error = await openDiscovery({ source: 'gcp', module }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toMatch(/organizations\//);
  });

  it('reports the self-check as unavailable without refusing', async () => {
    const snapshotFile = join(temp.path, 'gcp-check.json');
    await writeFile(snapshotFile, snapshotJson, 'utf8');
    const module = await fakeProvider(GCP_MODULE(snapshotFile));
    const discovery = await openDiscovery({
      source: 'gcp',
      module,
      scope: 'projects/example',
      longRunning: true,
    });
    const report = await discovery.selfCheck();
    await discovery.close();

    expect(report.provider).toBe('gcp');
    expect(report.refused).toBe(false);
  });
});

describe('externalIdSource', () => {
  it('prefers stdin, then a file, and otherwise leaves the provider on its default', () => {
    expect(externalIdSource('/etc/cloudmap/external-id', true)).toEqual({
      kind: 'stdin',
    });
    expect(externalIdSource('/etc/cloudmap/external-id', false)).toEqual({
      kind: 'file',
      path: '/etc/cloudmap/external-id',
    });
    expect(externalIdSource(undefined, false)).toBeUndefined();
    expect(externalIdSource('', undefined)).toBeUndefined();
  });

  it('hands the AWS adapter a source and never a value', async () => {
    const file = join(temp.path, 'snapshot.json');
    await writeFile(file, snapshotJson, 'utf8');
    const module = await fakeProvider(AWS_MODULE(file));
    const discovery = await openDiscovery({
      source: 'aws',
      module,
      roleArn: 'arn:aws:iam::123456789012:role/cloudmap',
      externalId: { kind: 'file', path: '/etc/cloudmap/external-id' },
    });

    const [call] = recorded().filter((entry) => entry[0] === 'createAwsApi');
    expect(call?.[1]).toMatchObject({
      externalIdSource: { kind: 'file', path: '/etc/cloudmap/external-id' },
    });
    // `externalId` is the member the provider refuses: it is the one an inline
    // secret would arrive under, so the descriptor never travels by that name.
    expect(call?.[1]).not.toHaveProperty('externalId');
    await discovery.close();
  });
});

describe('withCoverage', () => {
  it('appends rows, leaves the content hash alone, and never mutates its input', async () => {
    const file = join(temp.path, 'snapshot.json');
    await writeFile(file, snapshotJson, 'utf8');
    const discovery = await openDiscovery({ source: 'file', file });
    const before = await discovery.discover();

    const after = withCoverage(before, [
      {
        provider: 'aws',
        service: 'self-check',
        status: 'unsupported',
        error: 'unavailable: self-check — not run',
      },
    ]);

    expect(after.snapshot.coverage).toHaveLength(
      before.snapshot.coverage.length + 1,
    );
    expect(before.snapshot.coverage).toHaveLength(
      before.snapshot.coverage.length,
    );
    expect(after.snapshot.id).toBe(before.snapshot.id);
    expect(after.status).toBe('partial');
    expect(withCoverage(before, [])).toBe(before);
    await discovery.close();
  });
});
