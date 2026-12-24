// SPDX-License-Identifier: MIT

/**
 * The contract of 05-TECH-DOC.md §12.1: the provider asks for nothing the
 * shipped policy does not grant, and the shipped policy grants nothing the
 * provider does not ask for.
 */
import { awsInventoryActions, awsPolicyStatement } from '@mihari/cloudmap/policy';
import { describe, expect, it } from 'vitest';

import { WHOLE_ESTATE_FIXTURE } from '../__fixtures__/longtail.js';
import { scanAws } from '../discover.js';
import { createRecordedApi } from '../testing.js';
import { OPERATIONS, operationAction, operationNames } from './operations.js';

const asList = (value: string | readonly string[] | undefined): readonly string[] =>
  value === undefined ? [] : typeof value === 'string' ? [value] : [...value];

/** The three statements a discovery run can exercise; `CloudmapSelfCheck` belongs to the agent (P2-PKG-3). */
const grantedActions = new Set([
  ...awsInventoryActions(),
  ...asList(awsPolicyStatement('CloudmapApiGatewayRead')?.Action),
  ...asList(awsPolicyStatement('CloudmapOptInRegionsOptional')?.Action),
]);

const requestedActions = new Set(OPERATIONS.map((operation) => operation.action));

/** 05-TECH-DOC.md §12.2 — actions the self-check refuses or warns on; the policy must never grant them. */
const DENY_LIST = Object.freeze([
  'ec2:RunInstances',
  'ec2:TerminateInstances',
  'ec2:AuthorizeSecurityGroupIngress',
  'iam:CreateAccessKey',
  'iam:PassRole',
  'iam:AttachRolePolicy',
  's3:PutObject',
  's3:DeleteObject',
  'lambda:UpdateFunctionCode',
  's3:GetObject',
  'dynamodb:GetItem',
  'dynamodb:Scan',
  'sqs:ReceiveMessage',
  'secretsmanager:GetSecretValue',
  'ssm:GetParameter',
  'logs:GetLogEvents',
  'lambda:GetFunction',
  'kms:Decrypt',
  'sts:AssumeRole',
]);

describe('policy coverage', () => {
  it('asks for no action the shipped policy does not grant', () => {
    const excess = [...requestedActions].filter((action) => !grantedActions.has(action)).sort();
    expect(excess).toEqual([]);
  });

  it('leaves no granted action unused, so the policy stays least-privilege', () => {
    const unused = [...grantedActions].filter((action) => !requestedActions.has(action)).sort();
    expect(unused).toEqual([]);
  });

  it('never requests an action from the self-check deny-list', () => {
    expect([...requestedActions].filter((action) => DENY_LIST.includes(action))).toEqual([]);
  });

  it('keeps the policy and the deny-list disjoint', () => {
    expect([...grantedActions].filter((action) => DENY_LIST.includes(action))).toEqual([]);
  });

  it('routes every API Gateway read through the single scoped apigateway:GET action', () => {
    const apigateway = OPERATIONS.filter((operation) => operation.service === 'apigateway');
    expect(apigateway.length).toBeGreaterThan(0);
    expect(new Set(apigateway.map((operation) => operation.action))).toEqual(new Set(['apigateway:GET']));
  });

  it('names s3:ListBuckets by its IAM action, which is not its command name', () => {
    expect(operationAction('s3:ListBuckets')).toBe('s3:ListAllMyBuckets');
  });
});

/**
 * The catalogue-vs-policy comparison above proves the *table* and the document
 * agree. This one closes the last gap: that the table is not aspirational. A
 * scan over the recorded estate must issue every granted action and no other —
 * a grant nothing exercises is an over-permission the customer's security team
 * will ask about, and an action issued outside the policy is a run-time denial
 * the customer cannot diagnose.
 */
describe('the recorded fixtures exercise exactly the shipped policy', () => {
  const issuedActions = async (): Promise<ReadonlySet<string>> => {
    const api = createRecordedApi(WHOLE_ESTATE_FIXTURE);
    await scanAws(api, {
      regions: ['eu-west-1'],
      observedAt: '2026-09-09T00:00:00.000Z',
      paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
    });
    return new Set(api.operations().flatMap((name) => {
      const action = operationAction(name);
      return action === undefined ? [] : [action];
    }));
  };

  it('leaves no granted action unexercised by the fixtures', async () => {
    const issued = await issuedActions();
    expect([...grantedActions].filter((action) => !issued.has(action)).sort()).toEqual([]);
  });

  it('issues no action the policy does not grant', async () => {
    const issued = await issuedActions();
    expect([...issued].filter((action) => !grantedActions.has(action)).sort()).toEqual([]);
  });
});

describe('operation catalogue', () => {
  it('has a unique name per operation', () => {
    expect(new Set(operationNames()).size).toBe(OPERATIONS.length);
  });

  it('declares either a pagination plan or the reason the API has none', () => {
    const bad = OPERATIONS.filter((o) => (o.paging === undefined) === (o.unpaginated === undefined));
    expect(bad.map((o) => o.name)).toEqual([]);
  });

  it('paginates every EC2 call the API paginates', () => {
    const unpaginated = OPERATIONS.filter((o) => o.service === 'ec2' && o.paging === undefined).map((o) => o.name);
    expect(unpaginated.sort()).toEqual([
      'ec2:DescribeAddresses',
      'ec2:DescribeAvailabilityZones',
      'ec2:DescribeCustomerGateways',
      'ec2:DescribeRegions',
      'ec2:DescribeVpnConnections',
      'ec2:DescribeVpnGateways',
    ]);
  });

  it('matches every pagination input token with one output token', () => {
    const bad = OPERATIONS.filter((o) => o.paging !== undefined && o.paging.inputToken.length !== o.paging.outputToken.length);
    expect(bad.map((o) => o.name)).toEqual([]);
  });

  it('names the SDK client package and command of every operation', () => {
    const bad = OPERATIONS.filter((o) => !o.client.startsWith('@aws-sdk/client-') || !o.command.endsWith('Command'));
    expect(bad.map((o) => o.name)).toEqual([]);
  });
});
