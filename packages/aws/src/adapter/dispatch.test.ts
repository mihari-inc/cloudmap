// SPDX-License-Identifier: MIT

/**
 * One case per SDK package the catalogue names: the adapter reaches the right
 * client class with the right command class and hands it the request verbatim.
 *
 * The cases below are the `@aws-sdk/client-*` packages `OPERATIONS` refers to,
 * which `conformance.test.ts` asserts is the whole set — so a new client cannot
 * be added without a case here.
 */
import { AccountClient, ListRegionsCommand } from '@aws-sdk/client-account';
import { ACMClient, ListCertificatesCommand } from '@aws-sdk/client-acm';
import { APIGatewayClient, GetRestApisCommand } from '@aws-sdk/client-api-gateway';
import { ApiGatewayV2Client, GetApisCommand } from '@aws-sdk/client-apigatewayv2';
import { AutoScalingClient, DescribeAutoScalingGroupsCommand } from '@aws-sdk/client-auto-scaling';
import { CloudFrontClient, ListDistributionsCommand } from '@aws-sdk/client-cloudfront';
import { DescribeConnectionsCommand, DirectConnectClient } from '@aws-sdk/client-direct-connect';
import { DynamoDBClient, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DescribeInstancesCommand, EC2Client } from '@aws-sdk/client-ec2';
import { DescribeRepositoriesCommand, ECRClient } from '@aws-sdk/client-ecr';
import { DescribeServicesCommand, ECSClient } from '@aws-sdk/client-ecs';
import { DescribeFileSystemsCommand as DescribeEfsFileSystemsCommand, EFSClient } from '@aws-sdk/client-efs';
import { DescribeClusterCommand, EKSClient } from '@aws-sdk/client-eks';
import { DescribeLoadBalancersCommand, ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { DescribeCacheClustersCommand, ElastiCacheClient } from '@aws-sdk/client-elasticache';
import { EventBridgeClient, ListEventBusesCommand } from '@aws-sdk/client-eventbridge';
import { DescribeFileSystemsCommand as DescribeFsxFileSystemsCommand, FSxClient } from '@aws-sdk/client-fsx';
import { KinesisClient, ListStreamsCommand } from '@aws-sdk/client-kinesis';
import { LambdaClient, ListFunctionsCommand } from '@aws-sdk/client-lambda';
import { ListDomainNamesCommand, OpenSearchClient } from '@aws-sdk/client-opensearch';
import { DescribeDBInstancesCommand, RDSClient } from '@aws-sdk/client-rds';
import { DescribeClustersCommand, RedshiftClient } from '@aws-sdk/client-redshift';
import { GetResourcesCommand, ResourceGroupsTaggingAPIClient } from '@aws-sdk/client-resource-groups-tagging-api';
import { ListHostedZonesCommand, Route53Client } from '@aws-sdk/client-route-53';
import { ListBucketsCommand, S3Client } from '@aws-sdk/client-s3';
import { ListTopicsCommand, SNSClient } from '@aws-sdk/client-sns';
import { ListQueuesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { ListWebACLsCommand, WAFV2Client } from '@aws-sdk/client-wafv2';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, describe, expect, it } from 'vitest';

import { GLOBAL_REGION, operation } from '../api/operations.js';
import { createAwsApi } from './api.js';
import { IAM_CLIENT, SDK_PACKAGES } from './sdk.js';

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

/** What the adapter recorded on one command instance. */
const inputsOf = (calls: readonly { readonly args: readonly unknown[] }[]): readonly unknown[] =>
  calls.map((call) => (call.args[0] as { readonly input: unknown }).input);

/** One dispatch case: it installs its own stub and reads back what the command received. */
interface DispatchCase {
  readonly operation: string;
  readonly region: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly arm: () => () => readonly unknown[];
}

const CASES: readonly DispatchCase[] = [
  {
    operation: 'sts:GetCallerIdentity',
    region: GLOBAL_REGION,
    input: {},
    arm: () => {
      const mock = track(mockClient(STSClient)).on(GetCallerIdentityCommand).resolves({});
      return () => inputsOf(mock.commandCalls(GetCallerIdentityCommand));
    },
  },
  {
    operation: 'tag:GetResources',
    region: 'eu-west-1',
    input: { ResourcesPerPage: 100 },
    arm: () => {
      const mock = track(mockClient(ResourceGroupsTaggingAPIClient)).on(GetResourcesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(GetResourcesCommand));
    },
  },
  {
    operation: 'account:ListRegions',
    region: GLOBAL_REGION,
    input: { MaxResults: 50 },
    arm: () => {
      const mock = track(mockClient(AccountClient)).on(ListRegionsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListRegionsCommand));
    },
  },
  {
    operation: 'ec2:DescribeInstances',
    region: 'eu-west-1',
    input: { MaxResults: 1000 },
    arm: () => {
      const mock = track(mockClient(EC2Client)).on(DescribeInstancesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeInstancesCommand));
    },
  },
  {
    operation: 'elbv2:DescribeLoadBalancers',
    region: 'eu-west-1',
    input: { PageSize: 400 },
    arm: () => {
      const mock = track(mockClient(ElasticLoadBalancingV2Client)).on(DescribeLoadBalancersCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeLoadBalancersCommand));
    },
  },
  {
    operation: 'autoscaling:DescribeAutoScalingGroups',
    region: 'eu-west-1',
    input: { MaxRecords: 100 },
    arm: () => {
      const mock = track(mockClient(AutoScalingClient)).on(DescribeAutoScalingGroupsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeAutoScalingGroupsCommand));
    },
  },
  {
    operation: 'ecs:DescribeServices',
    region: 'eu-west-1',
    input: { cluster: 'arn:aws:ecs:eu-west-1:123456789012:cluster/app', services: ['api'] },
    arm: () => {
      const mock = track(mockClient(ECSClient)).on(DescribeServicesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeServicesCommand));
    },
  },
  {
    operation: 'eks:DescribeCluster',
    region: 'eu-west-1',
    input: { name: 'prod' },
    arm: () => {
      const mock = track(mockClient(EKSClient)).on(DescribeClusterCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeClusterCommand));
    },
  },
  {
    operation: 'rds:DescribeDBInstances',
    region: 'eu-west-1',
    input: { MaxRecords: 100 },
    arm: () => {
      const mock = track(mockClient(RDSClient)).on(DescribeDBInstancesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeDBInstancesCommand));
    },
  },
  {
    operation: 'lambda:ListFunctions',
    region: 'eu-west-1',
    input: { MaxItems: 50 },
    arm: () => {
      const mock = track(mockClient(LambdaClient)).on(ListFunctionsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListFunctionsCommand));
    },
  },
  {
    operation: 's3:ListBuckets',
    region: GLOBAL_REGION,
    input: {},
    arm: () => {
      const mock = track(mockClient(S3Client)).on(ListBucketsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListBucketsCommand));
    },
  },
  {
    operation: 'sqs:ListQueues',
    region: 'eu-west-1',
    input: { MaxResults: 1000 },
    arm: () => {
      const mock = track(mockClient(SQSClient)).on(ListQueuesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListQueuesCommand));
    },
  },
  {
    operation: 'sns:ListTopics',
    region: 'eu-west-1',
    input: {},
    arm: () => {
      const mock = track(mockClient(SNSClient)).on(ListTopicsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListTopicsCommand));
    },
  },
  {
    operation: 'dynamodb:ListTables',
    region: 'eu-west-1',
    input: { Limit: 100 },
    arm: () => {
      const mock = track(mockClient(DynamoDBClient)).on(ListTablesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListTablesCommand));
    },
  },
  {
    operation: 'cloudfront:ListDistributions',
    region: GLOBAL_REGION,
    input: { MaxItems: 100 },
    arm: () => {
      const mock = track(mockClient(CloudFrontClient)).on(ListDistributionsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListDistributionsCommand));
    },
  },
  {
    operation: 'route53:ListHostedZones',
    region: GLOBAL_REGION,
    input: { MaxItems: 100 },
    arm: () => {
      const mock = track(mockClient(Route53Client)).on(ListHostedZonesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListHostedZonesCommand));
    },
  },
  {
    operation: 'elasticache:DescribeCacheClusters',
    region: 'eu-west-1',
    input: { MaxRecords: 100 },
    arm: () => {
      const mock = track(mockClient(ElastiCacheClient)).on(DescribeCacheClustersCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeCacheClustersCommand));
    },
  },
  {
    operation: 'apigateway:GetRestApis',
    region: 'eu-west-1',
    input: { limit: 500 },
    arm: () => {
      const mock = track(mockClient(APIGatewayClient)).on(GetRestApisCommand).resolves({});
      return () => inputsOf(mock.commandCalls(GetRestApisCommand));
    },
  },
  {
    operation: 'apigateway:GetApis',
    region: 'eu-west-1',
    input: { MaxResults: '100' },
    arm: () => {
      const mock = track(mockClient(ApiGatewayV2Client)).on(GetApisCommand).resolves({});
      return () => inputsOf(mock.commandCalls(GetApisCommand));
    },
  },
  {
    operation: 'efs:DescribeFileSystems',
    region: 'eu-west-1',
    input: { MaxItems: 100 },
    arm: () => {
      const mock = track(mockClient(EFSClient)).on(DescribeEfsFileSystemsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeEfsFileSystemsCommand));
    },
  },
  {
    operation: 'fsx:DescribeFileSystems',
    region: 'eu-west-1',
    input: { MaxResults: 100 },
    arm: () => {
      const mock = track(mockClient(FSxClient)).on(DescribeFsxFileSystemsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeFsxFileSystemsCommand));
    },
  },
  {
    operation: 'redshift:DescribeClusters',
    region: 'eu-west-1',
    input: { MaxRecords: 100 },
    arm: () => {
      const mock = track(mockClient(RedshiftClient)).on(DescribeClustersCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeClustersCommand));
    },
  },
  {
    operation: 'opensearch:ListDomainNames',
    region: 'eu-west-1',
    input: {},
    arm: () => {
      const mock = track(mockClient(OpenSearchClient)).on(ListDomainNamesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListDomainNamesCommand));
    },
  },
  {
    operation: 'kinesis:ListStreams',
    region: 'eu-west-1',
    input: { Limit: 100 },
    arm: () => {
      const mock = track(mockClient(KinesisClient)).on(ListStreamsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListStreamsCommand));
    },
  },
  {
    operation: 'eventbridge:ListEventBuses',
    region: 'eu-west-1',
    input: { Limit: 100 },
    arm: () => {
      const mock = track(mockClient(EventBridgeClient)).on(ListEventBusesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListEventBusesCommand));
    },
  },
  {
    operation: 'wafv2:ListWebACLs',
    region: 'eu-west-1',
    input: { Scope: 'REGIONAL', Limit: 100 },
    arm: () => {
      const mock = track(mockClient(WAFV2Client)).on(ListWebACLsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListWebACLsCommand));
    },
  },
  {
    operation: 'acm:ListCertificates',
    region: 'eu-west-1',
    input: { MaxItems: 100 },
    arm: () => {
      const mock = track(mockClient(ACMClient)).on(ListCertificatesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(ListCertificatesCommand));
    },
  },
  {
    operation: 'ecr:DescribeRepositories',
    region: 'eu-west-1',
    input: { maxResults: 100 },
    arm: () => {
      const mock = track(mockClient(ECRClient)).on(DescribeRepositoriesCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeRepositoriesCommand));
    },
  },
  {
    operation: 'directconnect:DescribeConnections',
    region: 'eu-west-1',
    input: {},
    arm: () => {
      const mock = track(mockClient(DirectConnectClient)).on(DescribeConnectionsCommand).resolves({});
      return () => inputsOf(mock.commandCalls(DescribeConnectionsCommand));
    },
  },
];

describe('adapter dispatch, one case per SDK package', () => {
  it.each(CASES.map((testCase) => [testCase.operation, testCase] as const))('issues %s on its own client', async (_name, testCase) => {
    const read = testCase.arm();
    const api = await createAwsApi();
    await api.send({ operation: testCase.operation, region: testCase.region, input: testCase.input });
    expect(read()).toEqual([testCase.input]);
    api.close();
  });

  it('covers every SDK package the catalogue names', () => {
    const covered = new Set(CASES.map((testCase) => operation(testCase.operation)?.client));
    const uncovered = [...SDK_PACKAGES].filter((packageName) => packageName !== IAM_CLIENT && !covered.has(packageName));
    expect(uncovered).toEqual([]);
    expect(new Set(CASES.map((testCase) => testCase.operation)).size).toBe(CASES.length);
  });
});
