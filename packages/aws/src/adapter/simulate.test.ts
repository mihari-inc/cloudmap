// SPDX-License-Identifier: MIT

/**
 * The self-check probe: `iam:SimulatePrincipalPolicy` over the published
 * deny-list, on the caller's own role and nothing else.
 *
 * The simulation is a read: it evaluates policies and changes nothing. What is
 * asserted here is that the adapter asks about the right principal — the role
 * behind an `assumed-role` session, path included — and that it never widens
 * `PolicySourceArn` beyond it.
 */
import { GetRoleCommand, IAMClient, SimulatePrincipalPolicyCommand } from '@aws-sdk/client-iam';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { CloudmapError } from '@mihari/cloudmap';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, describe, expect, it } from 'vitest';

import { createAwsApi } from './api.js';
import {
  E_AWS_SELF_CHECK_UNAVAILABLE,
  MAX_SIMULATED_ACTIONS,
  SELF_CHECK_OPERATIONS,
  SIMULATION_BROAD_RESOURCE,
  simulatePrincipalPolicy,
} from './simulate.js';

const restores: (() => void)[] = [];

const track = <T extends { restore: () => void }>(mock: T): T => {
  restores.push(() => {
    mock.restore();
  });
  return mock;
};

afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

const inputsOf = (calls: readonly { readonly args: readonly unknown[] }[]): readonly Record<string, unknown>[] =>
  calls.map((call) => (call.args[0] as { readonly input: Record<string, unknown> }).input);

const ASSUMED_ROLE = 'arn:aws:sts::123456789012:assumed-role/cloudmap-agent/i-0abc123';
const ACTIONS = Object.freeze(['s3:PutObject', 'kms:Decrypt']);

const arrange = (caller: string) => {
  const sts = track(mockClient(STSClient));
  sts.on(GetCallerIdentityCommand).resolves({ Account: '123456789012', Arn: caller });
  const iam = track(mockClient(IAMClient));
  return { sts, iam };
};

const awsError = (name: string, httpStatusCode: number): Error =>
  Object.assign(new Error(`${name} from the fixture`), { name, $metadata: { httpStatusCode } });

describe('simulatePrincipalPolicy', () => {
  it('simulates the deny-list against the caller\'s own role, path recovered with iam:GetRole', async () => {
    const { iam } = arrange(ASSUMED_ROLE);
    iam.on(GetRoleCommand).resolves({ Role: { Arn: 'arn:aws:iam::123456789012:role/agents/cloudmap-agent', RoleName: 'cloudmap-agent', Path: '/agents/', CreateDate: new Date(0), RoleId: 'AROA', AssumeRolePolicyDocument: '' } });
    iam.on(SimulatePrincipalPolicyCommand).resolves({ EvaluationResults: [{ EvalActionName: 's3:PutObject', EvalDecision: 'implicitDeny', EvalResourceName: '*' }] });

    const api = await createAwsApi();
    const result = await simulatePrincipalPolicy(api, ACTIONS);

    expect(inputsOf(iam.commandCalls(GetRoleCommand))).toEqual([{ RoleName: 'cloudmap-agent' }]);
    expect(inputsOf(iam.commandCalls(SimulatePrincipalPolicyCommand))).toEqual([
      {
        PolicySourceArn: 'arn:aws:iam::123456789012:role/agents/cloudmap-agent',
        ActionNames: [...ACTIONS],
        ResourceArns: [SIMULATION_BROAD_RESOURCE],
      },
    ]);
    expect(result).toEqual({ EvaluationResults: [{ EvalActionName: 's3:PutObject', EvalDecision: 'implicitDeny', EvalResourceName: '*' }] });
    api.close();
  });

  it('falls back to the ARN derived from the session when iam:GetRole is denied', async () => {
    const { iam } = arrange(ASSUMED_ROLE);
    iam.on(GetRoleCommand).rejects(awsError('AccessDenied', 403));
    iam.on(SimulatePrincipalPolicyCommand).resolves({ EvaluationResults: [] });

    const api = await createAwsApi();
    await simulatePrincipalPolicy(api, ACTIONS);

    expect(inputsOf(iam.commandCalls(SimulatePrincipalPolicyCommand))[0]?.PolicySourceArn).toBe(
      'arn:aws:iam::123456789012:role/cloudmap-agent',
    );
    api.close();
  });

  it('uses an IAM principal ARN unchanged, and asks for no role lookup', async () => {
    const { iam } = arrange('arn:aws:iam::123456789012:user/deployer');
    iam.on(SimulatePrincipalPolicyCommand).resolves({ EvaluationResults: [] });

    const api = await createAwsApi();
    await simulatePrincipalPolicy(api, ACTIONS);

    expect(iam.commandCalls(GetRoleCommand)).toHaveLength(0);
    expect(inputsOf(iam.commandCalls(SimulatePrincipalPolicyCommand))[0]?.PolicySourceArn).toBe(
      'arn:aws:iam::123456789012:user/deployer',
    );
    api.close();
  });

  it('re-simulates the same actions against the discovered ARNs it is handed', async () => {
    const { iam } = arrange('arn:aws:iam::123456789012:role/cloudmap');
    iam.on(SimulatePrincipalPolicyCommand).resolves({ EvaluationResults: [] });

    const api = await createAwsApi();
    await simulatePrincipalPolicy(api, ACTIONS, ['arn:aws:s3:::bucket', 'arn:aws:lambda:eu-west-1:123456789012:function:f']);

    expect(inputsOf(iam.commandCalls(SimulatePrincipalPolicyCommand))[0]?.ResourceArns).toEqual([
      'arn:aws:s3:::bucket',
      'arn:aws:lambda:eu-west-1:123456789012:function:f',
    ]);
    api.close();
  });

  it('assembles every page of a truncated simulation', async () => {
    const { iam } = arrange('arn:aws:iam::123456789012:role/cloudmap');
    iam
      .on(SimulatePrincipalPolicyCommand)
      .resolvesOnce({ EvaluationResults: [{ EvalActionName: 's3:PutObject', EvalDecision: 'allowed' }], IsTruncated: true, Marker: 'page-2' })
      .resolves({ EvaluationResults: [{ EvalActionName: 'kms:Decrypt', EvalDecision: 'allowed' }] });

    const api = await createAwsApi();
    const result = await simulatePrincipalPolicy(api, ACTIONS);

    expect(result.EvaluationResults).toEqual([
      { EvalActionName: 's3:PutObject', EvalDecision: 'allowed' },
      { EvalActionName: 'kms:Decrypt', EvalDecision: 'allowed' },
    ]);
    expect(inputsOf(iam.commandCalls(SimulatePrincipalPolicyCommand))[1]?.Marker).toBe('page-2');
    api.close();
  });

  it('splits an action list longer than the API accepts into several calls', async () => {
    const { iam } = arrange('arn:aws:iam::123456789012:role/cloudmap');
    iam.on(SimulatePrincipalPolicyCommand).resolves({ EvaluationResults: [] });
    const actions = Array.from({ length: MAX_SIMULATED_ACTIONS + 1 }, (_value, index) => `svc:Action${String(index)}`);

    const api = await createAwsApi();
    await simulatePrincipalPolicy(api, actions);

    const calls = inputsOf(iam.commandCalls(SimulatePrincipalPolicyCommand));
    expect(calls).toHaveLength(2);
    expect((calls[0]?.ActionNames as readonly string[]).length).toBe(MAX_SIMULATED_ACTIONS);
    expect((calls[1]?.ActionNames as readonly string[]).length).toBe(1);
    api.close();
  });

  it('says which statement is missing when the simulation itself is denied', async () => {
    const { iam } = arrange('arn:aws:iam::123456789012:role/cloudmap');
    iam.on(SimulatePrincipalPolicyCommand).rejects(awsError('AccessDenied', 403));

    const api = await createAwsApi();
    const error = await simulatePrincipalPolicy(api, ACTIONS).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CloudmapError);
    expect((error as CloudmapError).code).toBe(E_AWS_SELF_CHECK_UNAVAILABLE);
    expect((error as CloudmapError).message).toContain('CloudmapSelfCheck');
    api.close();
  });

  it('refuses an object this package did not build', async () => {
    const foreign = { send: async (): Promise<Readonly<Record<string, unknown>>> => ({}) };
    await expect(simulatePrincipalPolicy(foreign, ACTIONS)).rejects.toBeInstanceOf(CloudmapError);
  });
});

describe('SELF_CHECK_OPERATIONS', () => {
  it('enumerates exactly the two IAM calls the probe can make', () => {
    expect(SELF_CHECK_OPERATIONS.map((entry) => entry.action)).toEqual(['iam:SimulatePrincipalPolicy', 'iam:GetRole']);
    expect(SELF_CHECK_OPERATIONS.every((entry) => entry.client === '@aws-sdk/client-iam')).toBe(true);
  });
});

describe('simulatePrincipalPolicy input validation', () => {
  it('refuses an empty action list rather than reporting a clean check', async () => {
    const { iam } = arrange('arn:aws:iam::123456789012:role/cloudmap');
    iam.on(SimulatePrincipalPolicyCommand).resolves({ EvaluationResults: [] });

    const api = await createAwsApi();
    await expect(simulatePrincipalPolicy(api, [])).rejects.toBeInstanceOf(CloudmapError);
    expect(iam.commandCalls(SimulatePrincipalPolicyCommand)).toHaveLength(0);
    api.close();
  });
});
