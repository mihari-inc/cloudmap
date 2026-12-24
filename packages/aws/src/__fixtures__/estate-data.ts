// SPDX-License-Identifier: MIT

/**
 * The data half of the recorded estate: RDS, Lambda, ElastiCache, DynamoDB,
 * SQS, SNS, API Gateway, S3, CloudFront and Route 53.
 *
 * Shapes are derived from the published AWS API references (verified
 * 2026-09-09), not captured from a live account. Every identifier is synthetic.
 */
import type { RecordedResponses } from '../testing.js';
import { ACCOUNT, ARN, LAMBDA_ARN, QUEUE_ARN, QUEUE_URL, REGION, RDS_ARN, SECRET_ENV_VALUE, TABLE_ARN, TOPIC_ARN, tag } from './estate-shared.js';

/** The data, messaging, CDN and DNS services of the estate. */
export const ESTATE_DATA: RecordedResponses = Object.freeze({
  'rds:DescribeDBInstances': {
    DBInstances: [
      {
        DBInstanceIdentifier: 'orders',
        DBInstanceArn: RDS_ARN,
        DBInstanceClass: 'db.t4g.micro',
        Engine: 'postgres',
        EngineVersion: '17.2',
        DBInstanceStatus: 'available',
        AllocatedStorage: 20,
        PubliclyAccessible: false,
        AvailabilityZone: 'eu-west-1b',
        DBSubnetGroup: { DBSubnetGroupName: 'orders-subnets', VpcId: 'vpc-0a1b2c3d' },
        VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-db', Status: 'active' }],
        Endpoint: { Address: 'orders.abcdef.eu-west-1.rds.amazonaws.com', Port: 5432 },
        InstanceCreateTime: '2026-01-01T07:00:00.000Z',
      },
    ],
  },
  'rds:DescribeDBClusters': { DBClusters: [] },
  'rds:DescribeDBSubnetGroups': {
    DBSubnetGroups: [
      {
        DBSubnetGroupName: 'orders-subnets',
        VpcId: 'vpc-0a1b2c3d',
        Subnets: [{ SubnetIdentifier: 'subnet-private' }, { SubnetIdentifier: 'subnet-public' }],
      },
    ],
  },
  'rds:ListTagsForResource': { TagList: [tag('env', 'prod')] },
  'lambda:ListFunctions': {
    Functions: [
      {
        FunctionName: 'orders-api',
        FunctionArn: LAMBDA_ARN,
        Runtime: 'nodejs22.x',
        Handler: 'index.handler',
        MemorySize: 512,
        Timeout: 30,
        State: 'Active',
        VpcConfig: { VpcId: 'vpc-0a1b2c3d', SubnetIds: ['subnet-private'], SecurityGroupIds: ['sg-web'] },
      },
    ],
  },
  'lambda:GetFunctionConfiguration': {
    FunctionName: 'orders-api',
    FunctionArn: LAMBDA_ARN,
    Environment: { Variables: { TABLE_ARN, QUEUE_URL, DB_PASSWORD: SECRET_ENV_VALUE } },
  },
  'lambda:ListTags': { Tags: { env: 'prod' } },
  'elasticache:DescribeCacheClusters': {
    CacheClusters: [
      {
        CacheClusterId: 'sessions',
        ARN: `${ARN}elasticache:${REGION}:${ACCOUNT}:cluster:sessions`,
        Engine: 'redis',
        EngineVersion: '7.1',
        CacheNodeType: 'cache.t4g.micro',
        NumCacheNodes: 1,
        CacheClusterStatus: 'available',
        PreferredAvailabilityZone: 'eu-west-1b',
        CacheSubnetGroupName: 'cache-subnets',
        SecurityGroups: [{ SecurityGroupId: 'sg-db', Status: 'active' }],
        ConfigurationEndpoint: { Address: 'sessions.abcdef.0001.euw1.cache.amazonaws.com', Port: 6379 },
      },
    ],
  },
  'elasticache:DescribeReplicationGroups': { ReplicationGroups: [] },
  'elasticache:DescribeCacheSubnetGroups': {
    CacheSubnetGroups: [
      { CacheSubnetGroupName: 'cache-subnets', VpcId: 'vpc-0a1b2c3d', Subnets: [{ SubnetIdentifier: 'subnet-private' }] },
    ],
  },
  'elasticache:ListTagsForResource': { TagList: [] },
  'dynamodb:ListTables': { TableNames: ['orders'] },
  'dynamodb:DescribeTable': {
    Table: {
      TableName: 'orders',
      TableArn: TABLE_ARN,
      TableStatus: 'ACTIVE',
      ItemCount: 42,
      TableSizeBytes: 1_073_741_824,
      CreationDateTime: '2026-01-01T06:00:00.000Z',
      KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    },
  },
  'dynamodb:ListTagsOfResource': { Tags: [tag('env', 'prod')] },
  'sqs:ListQueues': { QueueUrls: [QUEUE_URL] },
  'sqs:GetQueueAttributes': {
    Attributes: { QueueArn: QUEUE_ARN, VisibilityTimeout: '30', ApproximateNumberOfMessages: '3' },
  },
  'sqs:ListQueueTags': { Tags: { env: 'prod' } },
  'sns:ListTopics': { Topics: [{ TopicArn: TOPIC_ARN }] },
  'sns:GetTopicAttributes': { Attributes: { TopicArn: TOPIC_ARN, DisplayName: 'alerts', SubscriptionsConfirmed: '2' } },
  'sns:ListTagsForResource': { Tags: [tag('env', 'prod')] },
  'apigateway:GetRestApis': {
    items: [{ id: 'abc123', name: 'legacy', createdDate: '2026-01-01T05:00:00.000Z', tags: { env: 'prod' } }],
  },
  'apigateway:GetResources': {
    items: [
      {
        id: 'r1',
        path: '/orders',
        resourceMethods: {
          GET: {
            httpMethod: 'GET',
            methodIntegration: {
              type: 'AWS_PROXY',
              uri: `${ARN}apigateway:${REGION}:lambda:path/2015-03-31/functions/${LAMBDA_ARN}/invocations`,
            },
          },
        },
      },
    ],
  },
  'apigateway:GetApis': {
    Items: [
      {
        ApiId: 'http1',
        Name: 'orders-http',
        ProtocolType: 'HTTP',
        ApiEndpoint: 'https://http1.execute-api.eu-west-1.amazonaws.com',
        CreatedDate: '2026-01-01T05:30:00.000Z',
        Tags: { env: 'prod' },
      },
    ],
  },
  'apigateway:GetIntegrations': {
    Items: [{ IntegrationId: 'int1', IntegrationType: 'AWS_PROXY', IntegrationUri: LAMBDA_ARN }],
  },
  'apigateway:GetDomainNames': {
    items: [
      {
        domainName: 'api.example.com',
        regionalDomainName: 'd-abc123.execute-api.eu-west-1.amazonaws.com',
        domainNameStatus: 'AVAILABLE',
        endpointConfiguration: { types: ['REGIONAL'] },
      },
    ],
  },
  's3:ListBuckets': { Buckets: [{ Name: 'assets-eu', CreationDate: '2026-01-01T04:00:00.000Z' }] },
  's3:GetBucketLocation': { LocationConstraint: 'eu-west-1' },
  's3:GetBucketTagging': { TagSet: [tag('env', 'prod')] },
  'cloudfront:ListDistributions': {
    DistributionList: {
      Items: [
        {
          Id: 'E1ABCDEF',
          ARN: `${ARN}cloudfront::${ACCOUNT}:distribution/E1ABCDEF`,
          Status: 'Deployed',
          DomainName: 'd111111abcdef8.cloudfront.net',
          Enabled: true,
          Aliases: { Quantity: 1, Items: ['cdn.example.com'] },
          Origins: {
            Quantity: 2,
            Items: [
              { Id: 's3-assets', DomainName: 'assets-eu.s3.eu-west-1.amazonaws.com' },
              { Id: 'alb', DomainName: 'web-1234567890.eu-west-1.elb.amazonaws.com' },
            ],
          },
        },
      ],
    },
  },
  'cloudfront:GetDistribution': {
    Distribution: {
      Id: 'E1ABCDEF',
      ARN: `${ARN}cloudfront::${ACCOUNT}:distribution/E1ABCDEF`,
      Status: 'Deployed',
      DistributionConfig: {
        Enabled: true,
        Origins: { Quantity: 1, Items: [{ Id: 's3-assets', DomainName: 'assets-eu.s3.eu-west-1.amazonaws.com' }] },
      },
    },
  },
  'cloudfront:ListTagsForResource': { Tags: { Items: [tag('env', 'prod')] } },
  'route53:ListHostedZones': {
    HostedZones: [{ Id: '/hostedzone/Z1EXAMPLE', Name: 'example.com.', Config: { PrivateZone: false }, ResourceRecordSetCount: 3 }],
  },
  'route53:GetHostedZone': {
    HostedZone: { Id: '/hostedzone/Z1EXAMPLE', Name: 'example.com.' },
    VPCs: [],
  },
  'route53:ListResourceRecordSets': {
    ResourceRecordSets: [
      {
        Name: 'cdn.example.com.',
        Type: 'A',
        AliasTarget: { HostedZoneId: 'Z2FDTNDATAQYW2', DNSName: 'd111111abcdef8.cloudfront.net.', EvaluateTargetHealth: false },
      },
      { Name: 'db.example.com.', Type: 'CNAME', TTL: 300, ResourceRecords: [{ Value: 'orders.abcdef.eu-west-1.rds.amazonaws.com' }] },
      { Name: 'example.com.', Type: 'TXT', TTL: 300, ResourceRecords: [{ Value: '"v=spf1 -all"' }] },
    ],
  },
  'route53:ListTagsForResource': { ResourceTagSet: { ResourceType: 'hostedzone', ResourceId: 'Z1EXAMPLE', Tags: [] } },
});
