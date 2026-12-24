// SPDX-License-Identifier: MIT

/**
 * The adapter's behaviour, against `aws-sdk-client-mock`.
 *
 * Nothing here opens a socket, reads a credential file or touches a metadata
 * endpoint: `mockClient` replaces `Client#send` on the prototype, so the client
 * is built exactly as production builds it — ambient credential provider and
 * all — and that provider is simply never resolved.
 */
import { DescribeVpcsCommand, EC2Client } from '@aws-sdk/client-ec2';
import { AccessDeniedException, ECSClient, ListClustersCommand } from '@aws-sdk/client-ecs';
import { EKSClient, ListClustersCommand as ListEksClustersCommand, ThrottlingException } from '@aws-sdk/client-eks';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { CloudmapError } from '@mihari/cloudmap';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, describe, expect, it } from 'vitest';

import { GLOBAL_REGION } from '../api/operations.js';
import type { AwsApi } from '../api/operations.js';
import { E_AWS_STATIC_CREDENTIALS } from '../credentials.js';
import { listItems } from '../handlers/runtime.js';
import type { ScanContext } from '../handlers/runtime.js';
import { nodeContext } from '../normalize/node.js';
import { E_AWS_UNKNOWN_OPERATION, fetchItems, fetchPages } from '../runtime/paginate.js';
import { DEFAULT_GLOBAL_REGION, createAwsApi } from './api.js';
import { E_AWS_ADAPTER_OPTION } from './api.js';
import type { AwsApiOptions } from './api.js';
import type { CredentialFactories, TemporaryCredentialOptions } from './credentials.js';

/** A sinon call, seen through the two members this file reads. */
interface StubCall {
  readonly args: readonly unknown[];
  readonly thisValue: unknown;
}

/** What one recorded command carried, and the resolved config of its client. */
interface Recorded {
  readonly input: Readonly<Record<string, unknown>>;
  readonly config: Readonly<Record<string, unknown>>;
}

const recorded = (calls: readonly StubCall[]): readonly Recorded[] =>
  calls.map((call) => ({
    input: (call.args[0] as { readonly input: Readonly<Record<string, unknown>> }).input,
    config: (call.thisValue as { readonly config: Readonly<Record<string, unknown>> }).config,
  }));

const provided = async (config: Readonly<Record<string, unknown>>, key: string): Promise<unknown> =>
  await (config[key] as () => Promise<unknown>)();

const restores: (() => void)[] = [];

/** Registers a stub for teardown; the generic keeps the client's own typing. */
const track = <T extends { restore: () => void }>(mock: T): T => {
  restores.push(() => {
    mock.restore();
  });
  return mock;
};

afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

const NO_WAIT = { sleep: async (): Promise<void> => undefined, random: () => 0 } as const;

const context = (api: AwsApi, region: string): ScanContext => ({
  api,
  node: nodeContext({ account: '123456789012', observedAt: '2026-09-09T00:00:00.000Z' }),
  region,
  paginate: NO_WAIT,
  envHeuristic: true,
});

const awsError = (name: string, httpStatusCode: number): Error =>
  Object.assign(new Error(`${name} from the fixture`), { name, $metadata: { httpStatusCode } });

const spyFactories = (): {
  readonly factories: CredentialFactories;
  readonly ambientCalls: () => number;
  readonly hops: () => readonly TemporaryCredentialOptions[];
} => {
  const provider = fromNodeProviderChain();
  const hops: TemporaryCredentialOptions[] = [];
  let ambient = 0;
  return {
    factories: {
      ambient: () => {
        ambient += 1;
        return provider;
      },
      temporary: (options: TemporaryCredentialOptions) => {
        hops.push(options);
        return provider;
      },
    },
    ambientCalls: () => ambient,
    hops: () => hops,
  };
};

describe('createAwsApi credentials', () => {
  it('refuses every member through which a static key could arrive', async () => {
    for (const member of ['accessKeyId', 'secretAccessKey', 'sessionToken', 'credentials', 'externalId']) {
      const error = await createAwsApi({ [member]: 'AKIAIOSFODNN7EXAMPLE' }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CloudmapError);
      expect((error as CloudmapError).code).toBe(E_AWS_STATIC_CREDENTIALS);
      expect((error as CloudmapError).message).toContain(member);
    }
  });

  it('builds every client from the ambient chain and leaves the retries to backoff.ts', async () => {
    const mock = track(mockClient(EC2Client));
    mock.on(DescribeVpcsCommand).resolves({ Vpcs: [] });
    const probe = spyFactories();
    const api = await createAwsApi({}, { credentials: probe.factories });
    await api.send({ operation: 'ec2:DescribeVpcs', region: 'eu-west-1', input: {} });

    expect(probe.ambientCalls()).toBe(1);
    const [call] = recorded(mock.commandCalls(DescribeVpcsCommand));
    expect(typeof call?.config.credentials).toBe('function');
    await expect(provided(call?.config ?? {}, 'maxAttempts')).resolves.toBe(1);
    api.close();
  });
});

describe('createAwsApi dispatch', () => {
  it('sends the operation to the region of the call', async () => {
    const mock = track(mockClient(EC2Client));
    mock.on(DescribeVpcsCommand).resolves({ Vpcs: [] });
    const api = await createAwsApi();
    await api.send({ operation: 'ec2:DescribeVpcs', region: 'eu-west-1', input: { Filters: [] } });
    await api.send({ operation: 'ec2:DescribeVpcs', region: 'us-east-2', input: { Filters: [] } });

    const calls = recorded(mock.commandCalls(DescribeVpcsCommand));
    expect(calls.map((call) => call.input)).toEqual([{ Filters: [] }, { Filters: [] }]);
    await expect(provided(calls[0]?.config ?? {}, 'region')).resolves.toBe('eu-west-1');
    await expect(provided(calls[1]?.config ?? {}, 'region')).resolves.toBe('us-east-2');
    api.close();
  });

  it('sends a global operation to the global region, which is configurable', async () => {
    const mock = track(mockClient(STSClient));
    mock.on(GetCallerIdentityCommand).resolves({ Account: '123456789012' });
    const api = await createAwsApi();
    await api.send({ operation: 'sts:GetCallerIdentity', region: GLOBAL_REGION, input: {} });
    const pinned = await createAwsApi({ globalRegion: 'us-gov-west-1' });
    await pinned.send({ operation: 'sts:GetCallerIdentity', region: GLOBAL_REGION, input: {} });

    const calls = recorded(mock.commandCalls(GetCallerIdentityCommand));
    await expect(provided(calls[0]?.config ?? {}, 'region')).resolves.toBe(DEFAULT_GLOBAL_REGION);
    await expect(provided(calls[1]?.config ?? {}, 'region')).resolves.toBe('us-gov-west-1');
    api.close();
    pinned.close();
  });

  it('returns the response body without the SDK transport metadata', async () => {
    const mock = track(mockClient(EC2Client));
    mock
      .on(DescribeVpcsCommand)
      .resolves({ Vpcs: [{ VpcId: 'vpc-1' }], $metadata: { httpStatusCode: 200, requestId: 'req-1', attempts: 1 } });
    const api = await createAwsApi();
    const response = await api.send({ operation: 'ec2:DescribeVpcs', region: 'eu-west-1', input: {} });

    expect(response).toEqual({ Vpcs: [{ VpcId: 'vpc-1' }] });
    expect(Object.keys(response)).not.toContain('$metadata');
    api.close();
  });

  it('refuses an operation the catalogue does not enumerate, before any client is built', async () => {
    const mock = track(mockClient(EC2Client));
    const api = await createAwsApi();
    const error = await api.send({ operation: 'ec2:DeleteVpc', region: 'eu-west-1', input: {} }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CloudmapError);
    expect((error as CloudmapError).code).toBe(E_AWS_UNKNOWN_OPERATION);
    expect(mock.calls()).toHaveLength(0);
    expect(api.openClients()).toBe(0);
    api.close();
  });

  it('reuses one client per package and region, and destroys them on close', async () => {
    const mock = track(mockClient(EC2Client));
    mock.onAnyCommand().resolves({});
    const api = await createAwsApi();
    await api.send({ operation: 'ec2:DescribeVpcs', region: 'eu-west-1', input: {} });
    await api.send({ operation: 'ec2:DescribeSubnets', region: 'eu-west-1', input: {} });
    await api.send({ operation: 'ec2:DescribeVpcs', region: 'us-east-1', input: {} });

    expect(mock.calls()).toHaveLength(3);
    expect(api.openClients()).toBe(2);
    api.close();
    expect(api.openClients()).toBe(0);
  });
});

describe('createAwsApi through the pagination and coverage runtime', () => {
  it('assembles every page of a paginated listing', async () => {
    const mock = track(mockClient(EC2Client));
    mock
      .on(DescribeVpcsCommand)
      .resolvesOnce({ Vpcs: [{ VpcId: 'vpc-1' }], NextToken: 'page-2' })
      .resolves({ Vpcs: [{ VpcId: 'vpc-2' }] });
    const api = await createAwsApi();
    const result = await fetchItems(api, 'ec2:DescribeVpcs', 'eu-west-1', {}, 'Vpcs', NO_WAIT);

    expect(result.items).toEqual([{ VpcId: 'vpc-1' }, { VpcId: 'vpc-2' }]);
    expect(result.truncated).toBe(false);
    expect(recorded(mock.commandCalls(DescribeVpcsCommand)).map((call) => call.input)).toEqual([
      { MaxResults: 1000 },
      { MaxResults: 1000, NextToken: 'page-2' },
    ]);
    api.close();
  });

  it('retries a throttled call and returns the answer of the successful attempt', async () => {
    const mock = track(mockClient(EC2Client));
    mock.on(DescribeVpcsCommand).rejectsOnce(awsError('ThrottlingException', 429)).resolves({ Vpcs: [{ VpcId: 'vpc-1' }] });
    const api = await createAwsApi();
    const result = await fetchItems(api, 'ec2:DescribeVpcs', 'eu-west-1', {}, 'Vpcs', NO_WAIT);

    expect(result.items).toEqual([{ VpcId: 'vpc-1' }]);
    expect(mock.commandCalls(DescribeVpcsCommand)).toHaveLength(2);
    api.close();
  });

  it('turns AccessDenied into a coverage row rather than an exception', async () => {
    const mock = track(mockClient(EC2Client));
    mock.on(DescribeVpcsCommand).rejects(awsError('AccessDeniedException', 403));
    const api = await createAwsApi();
    const outcome = await listItems(context(api, 'eu-west-1'), 'ec2', 'ec2:DescribeVpcs', {}, 'Vpcs');

    expect(outcome.value).toEqual([]);
    expect(outcome.coverage).toEqual([
      {
        provider: 'aws',
        region: 'eu-west-1',
        service: 'ec2',
        status: 'denied',
        error: 'AccessDeniedException: AccessDeniedException from the fixture',
      },
    ]);
    expect(mock.commandCalls(DescribeVpcsCommand)).toHaveLength(1);
    api.close();
  });
});

/**
 * The same two outcomes, raised as the SDK itself raises them.
 *
 * The tests above build error objects by hand, which only proves the adapter
 * passes through what it is given. These two use the modelled exception classes
 * the service clients throw, so the claim "coverage.ts classifies what the SDK
 * throws" rests on the SDK's own objects.
 */
describe('createAwsApi with the SDK\'s own exception classes', () => {
  it('classifies a modelled AccessDeniedException as a denied coverage row', async () => {
    const mock = track(mockClient(ECSClient));
    mock.on(ListClustersCommand).rejects(new AccessDeniedException({ message: 'not authorized', $metadata: { httpStatusCode: 403 } }));
    const api = await createAwsApi();
    const outcome = await listItems(context(api, 'eu-west-1'), 'ecs', 'ecs:ListClusters', {}, 'clusterArns');

    expect(outcome.coverage).toEqual([
      { provider: 'aws', region: 'eu-west-1', service: 'ecs', status: 'denied', error: 'AccessDeniedException: not authorized' },
    ]);
    expect(mock.commandCalls(ListClustersCommand)).toHaveLength(1);
    api.close();
  });

  it('retries a modelled ThrottlingException and keeps the run going', async () => {
    const mock = track(mockClient(EKSClient));
    mock
      .on(ListEksClustersCommand)
      .rejectsOnce(new ThrottlingException({ message: 'rate exceeded', $metadata: { httpStatusCode: 429 } }))
      .resolves({ clusters: ['prod'] });
    const api = await createAwsApi();
    const outcome = await fetchPages(api, 'eks:ListClusters', 'eu-west-1', {}, NO_WAIT);

    expect(outcome.pages).toEqual([{ clusters: ['prod'] }]);
    expect(outcome.truncated).toBe(false);
    expect(mock.commandCalls(ListEksClustersCommand)).toHaveLength(2);
    api.close();
  });
});

/**
 * The one deviation 03-ARCHITECTURE.md §3 allows, driven through the public
 * entry point the CLI calls — `--role-arn` plus a *source* for the ExternalId.
 */
describe('createAwsApi role hop', () => {
  const ROLE = 'arn:aws:iam::210987654321:role/cloudmap-reader';

  it('assumes the role on top of the ambient chain, with the ExternalId its source produced', async () => {
    const probe = spyFactories();
    const api = await createAwsApi(
      { roleArn: ROLE, externalIdSource: { kind: 'file', path: '/run/secrets/eid' }, sessionName: 'cloudmap-agent-42' },
      { credentials: probe.factories, readers: { readFile: async (): Promise<string> => 'the-external-id\n' } },
    );

    expect(probe.ambientCalls()).toBe(1);
    expect(probe.hops()).toHaveLength(1);
    expect(probe.hops()[0]?.params).toEqual({
      RoleArn: ROLE,
      RoleSessionName: 'cloudmap-agent-42',
      ExternalId: 'the-external-id',
    });
    api.close();
  });

  it('reads the descriptor the CLI passes and never an inline value', async () => {
    const probe = spyFactories();
    const api = await createAwsApi(
      { roleArn: ROLE, externalIdSource: { kind: 'env' } },
      { credentials: probe.factories, readers: { env: { CLOUDMAP_EXTERNAL_ID: 'from-env' } } },
    );
    expect(probe.hops()[0]?.params.ExternalId).toBe('from-env');
    api.close();
  });

  it('refuses a malformed ExternalId descriptor instead of assuming a role without one', async () => {
    // The descriptor crosses a package boundary as plain JSON, so it is checked
    // at run time; the cast is what a JavaScript caller would hand over anyway.
    const malformed: readonly unknown[] = [{ kind: 'inline', value: 'secret' }, { kind: 'file' }, 'secret'];
    for (const source of malformed) {
      const options = { roleArn: ROLE, externalIdSource: source } as AwsApiOptions;
      const error = await createAwsApi(options).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CloudmapError);
      expect((error as CloudmapError).code).toBe(E_AWS_ADAPTER_OPTION);
    }
  });

  it('makes no hop at all when no role was named', async () => {
    const probe = spyFactories();
    const api = await createAwsApi({ scope: 'self', regions: ['eu-west-1'] }, { credentials: probe.factories });
    expect(probe.hops()).toEqual([]);
    api.close();
  });
});
