// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  AWS_INVENTORY_ACTION_COUNT,
  AWS_POLICY_SIDS,
  awsInventoryActions,
  awsPolicyDocument,
  awsPolicyStatement,
} from './aws.js';
import { assertValidAwsPolicy, validateAwsPolicy } from './validate.js';

const raw = JSON.parse(
  readFileSync(fileURLToPath(new URL('./aws.json', import.meta.url)), 'utf8'),
) as Record<string, unknown>;

describe('aws.json is the transcription of the published least-privilege policy', () => {
  it('parses as an IAM policy document with the 2012-10-17 version', () => {
    expect(raw['Version']).toBe('2012-10-17');
    expect(Array.isArray(raw['Statement'])).toBe(true);
  });

  it('carries exactly the four documented statements, in order', () => {
    expect(awsPolicyDocument().Statement.map((s) => s.Sid)).toEqual([
      'CloudmapInventoryRead',
      'CloudmapApiGatewayRead',
      'CloudmapOptInRegionsOptional',
      'CloudmapSelfCheck',
    ]);
    expect(AWS_POLICY_SIDS).toEqual([
      'CloudmapInventoryRead',
      'CloudmapApiGatewayRead',
      'CloudmapOptInRegionsOptional',
      'CloudmapSelfCheck',
    ]);
  });

  it('enumerates exactly 87 inventory read actions', () => {
    expect(awsInventoryActions()).toHaveLength(87);
    expect(AWS_INVENTORY_ACTION_COUNT).toBe(87);
  });

  it('lists every inventory action once', () => {
    const actions = awsInventoryActions();
    expect(new Set(actions).size).toBe(actions.length);
  });

  it('opens the inventory list with the identity and index calls', () => {
    expect(awsInventoryActions().slice(0, 3)).toEqual([
      'sts:GetCallerIdentity',
      'tag:GetResources',
      'ec2:DescribeRegions',
    ]);
  });

  it('closes the inventory list with the FR-DIS-15 long tail', () => {
    expect(awsInventoryActions().slice(-4)).toEqual([
      'acm:ListCertificates',
      'acm:DescribeCertificate',
      'ecr:DescribeRepositories',
      'directconnect:DescribeConnections',
    ]);
  });

  it('covers every documented service exactly as many times as published', () => {
    const perService = awsInventoryActions().reduce<Record<string, number>>((acc, action) => {
      const service = action.slice(0, action.indexOf(':'));
      return { ...acc, [service]: (acc[service] ?? 0) + 1 };
    }, {});
    expect(perService).toEqual({
      sts: 1,
      tag: 1,
      ec2: 21,
      elasticloadbalancing: 5,
      autoscaling: 1,
      ecs: 7,
      eks: 4,
      rds: 4,
      lambda: 3,
      s3: 3,
      sqs: 3,
      sns: 3,
      dynamodb: 3,
      cloudfront: 3,
      route53: 4,
      elasticache: 4,
      elasticfilesystem: 2,
      fsx: 1,
      redshift: 2,
      es: 2,
      kinesis: 2,
      events: 1,
      wafv2: 3,
      acm: 2,
      ecr: 1,
      directconnect: 1,
    });
  });
});

describe('no action is a wildcard', () => {
  it('has no action ending in "*"', () => {
    const all = awsPolicyDocument().Statement.flatMap((s) =>
      typeof s.Action === 'string' ? [s.Action] : [...s.Action],
    );
    expect(all.filter((a) => a.endsWith('*'))).toEqual([]);
  });

  it('has no service wildcard such as "ec2:*" or a bare "*"', () => {
    const all = awsPolicyDocument().Statement.flatMap((s) =>
      typeof s.Action === 'string' ? [s.Action] : [...s.Action],
    );
    expect(all.filter((a) => a.includes('*'))).toEqual([]);
  });

  it('grants no iam action beyond the three self-check calls', () => {
    const iam = awsPolicyDocument()
      .Statement.flatMap((s) => (typeof s.Action === 'string' ? [s.Action] : [...s.Action]))
      .filter((a) => a.startsWith('iam:'));
    expect(iam).toEqual([
      'iam:SimulatePrincipalPolicy',
      'iam:GetContextKeysForPrincipalPolicy',
      'iam:GetRole',
    ]);
  });
});

describe('apigateway:GET is resource-scoped', () => {
  const statement = awsPolicyStatement('CloudmapApiGatewayRead');

  it('grants the single apigateway:GET action', () => {
    expect(statement?.Action).toBe('apigateway:GET');
  });

  it('never grants it on Resource "*"', () => {
    expect(statement?.Resource).not.toBe('*');
    const resources = statement?.Resource ?? [];
    expect(Array.isArray(resources)).toBe(true);
    expect([...resources]).not.toContain('*');
  });

  it('scopes it to the published API Gateway inventory ARNs only', () => {
    expect(statement?.Resource).toEqual([
      'arn:aws:apigateway:*::/apis',
      'arn:aws:apigateway:*::/apis/*',
      'arn:aws:apigateway:*::/restapis',
      'arn:aws:apigateway:*::/restapis/*',
      'arn:aws:apigateway:*::/domainnames',
      'arn:aws:apigateway:*::/domainnames/*',
      'arn:aws:apigateway:*::/tags/*',
    ]);
  });

  it('never reaches the api-key, usage-plan or client-certificate sub-resources', () => {
    const resources = [...(statement?.Resource ?? [])].join(' ');
    expect(resources).not.toContain('apikeys');
    expect(resources).not.toContain('usageplans');
    expect(resources).not.toContain('clientcertificates');
  });
});

describe('the CloudmapSelfCheck statement', () => {
  const statement = awsPolicyStatement('CloudmapSelfCheck');

  it('exists', () => {
    expect(statement).toBeDefined();
    expect(statement?.Sid).toBe('CloudmapSelfCheck');
    expect(statement?.Effect).toBe('Allow');
  });

  it('grants the simulation trio', () => {
    expect(statement?.Action).toEqual([
      'iam:SimulatePrincipalPolicy',
      'iam:GetContextKeysForPrincipalPolicy',
      'iam:GetRole',
    ]);
  });

  it('is scoped to the calling principal, never to "*"', () => {
    expect(statement?.Resource).toBe('${aws:PrincipalArn}');
  });
});

describe('the opt-in regions statement', () => {
  it('is a single optional action', () => {
    expect(awsPolicyStatement('CloudmapOptInRegionsOptional')?.Action).toEqual([
      'account:ListRegions',
    ]);
  });
});

describe('the shipped document passes its own validator', () => {
  it('reports no violation', () => {
    expect(validateAwsPolicy(awsPolicyDocument())).toEqual([]);
  });

  it('does not throw', () => {
    expect(() => {
      assertValidAwsPolicy(awsPolicyDocument());
    }).not.toThrow();
  });
});
