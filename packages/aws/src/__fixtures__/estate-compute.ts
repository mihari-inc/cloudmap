// SPDX-License-Identifier: MIT

/**
 * Identity, the tagging index and the compute half of the recorded estate:
 * load balancing, Auto Scaling, ECS and EKS.
 *
 * Shapes are derived from the published AWS API references (verified
 * 2026-09-09), not captured from a live account. Every identifier is synthetic.
 */
import type { RecordedResponses } from '../testing.js';
import { ACCOUNT, ALB_ARN, ARN, EFS_ARN, QUEUE_URL, REGION, SECRET_ENV_VALUE, TASK_DEFINITION_ARN, TG_ARN, tag } from './estate-shared.js';

/** Identity, regions, the tagging index, ELBv2, Auto Scaling, ECS and EKS. */
export const ESTATE_COMPUTE: RecordedResponses = Object.freeze({
  'sts:GetCallerIdentity': {
    Account: ACCOUNT,
    Arn: `${ARN}sts::${ACCOUNT}:assumed-role/cloudmap-agent/i-0abc123`,
    UserId: 'AROAEXAMPLE:i-0abc123',
  },
  'account:ListRegions': {
    Regions: [
      { RegionName: 'eu-west-1', RegionOptStatus: 'ENABLED_BY_DEFAULT' },
      { RegionName: 'us-east-1', RegionOptStatus: 'ENABLED_BY_DEFAULT' },
    ],
  },
  'tag:GetResources': {
    ResourceTagMappingList: [
      { ResourceARN: `${ARN}ec2:${REGION}:${ACCOUNT}:instance/i-0abc123`, Tags: [tag('Name', 'web-1')] },
      { ResourceARN: EFS_ARN, Tags: [tag('Name', 'shared-state'), tag('env', 'prod')] },
    ],
  },
  'elbv2:DescribeLoadBalancers': {
    LoadBalancers: [
      {
        LoadBalancerArn: ALB_ARN,
        LoadBalancerName: 'web',
        DNSName: 'web-1234567890.eu-west-1.elb.amazonaws.com',
        CanonicalHostedZoneId: 'Z32O12XQLNTSW2',
        Scheme: 'internet-facing',
        Type: 'application',
        State: { Code: 'active' },
        VpcId: 'vpc-0a1b2c3d',
        IpAddressType: 'ipv4',
        AvailabilityZones: [
          { ZoneName: 'eu-west-1b', SubnetId: 'subnet-private' },
          { ZoneName: 'eu-west-1a', SubnetId: 'subnet-public' },
        ],
        SecurityGroups: ['sg-web'],
        CreatedTime: '2026-01-02T10:00:00.000Z',
      },
    ],
  },
  'elbv2:DescribeTargetGroups': {
    TargetGroups: [
      {
        TargetGroupArn: TG_ARN,
        TargetGroupName: 'web',
        Protocol: 'HTTP',
        Port: 8080,
        VpcId: 'vpc-0a1b2c3d',
        TargetType: 'instance',
        LoadBalancerArns: [ALB_ARN],
      },
    ],
  },
  'elbv2:DescribeListeners': {
    Listeners: [
      {
        ListenerArn: `${ALB_ARN.replace('loadbalancer', 'listener')}/1a2b`,
        LoadBalancerArn: ALB_ARN,
        Port: 443,
        Protocol: 'HTTPS',
        DefaultActions: [{ Type: 'forward', TargetGroupArn: TG_ARN }],
      },
    ],
  },
  'elbv2:DescribeTargetHealth': {
    TargetHealthDescriptions: [
      { Target: { Id: 'i-0abc123', Port: 8080 }, TargetHealth: { State: 'healthy' } },
      { Target: { Id: '10.0.1.5', Port: 8080 }, TargetHealth: { State: 'healthy' } },
    ],
  },
  'elbv2:DescribeTags': {
    TagDescriptions: [
      { ResourceArn: ALB_ARN, Tags: [tag('Name', 'web-alb')] },
      { ResourceArn: TG_ARN, Tags: [] },
    ],
  },
  'autoscaling:DescribeAutoScalingGroups': {
    AutoScalingGroups: [
      {
        AutoScalingGroupName: 'web-asg',
        AutoScalingGroupARN: `${ARN}autoscaling:${REGION}:${ACCOUNT}:autoScalingGroup:1a2b:autoScalingGroupName/web-asg`,
        MinSize: 1,
        MaxSize: 4,
        DesiredCapacity: 2,
        VPCZoneIdentifier: 'subnet-public,subnet-private',
        LaunchTemplate: { LaunchTemplateId: 'lt-0abc', LaunchTemplateName: 'web', Version: '$Latest' },
        Instances: [{ InstanceId: 'i-0abc123', AvailabilityZone: 'eu-west-1a', LifecycleState: 'InService', HealthStatus: 'Healthy' }],
        TargetGroupARNs: [TG_ARN],
        HealthCheckType: 'ELB',
        CreatedTime: '2026-01-02T09:00:00.000Z',
        Tags: [tag('Name', 'web-asg')],
      },
    ],
  },
  'ec2:DescribeLaunchTemplateVersions': {
    LaunchTemplateVersions: [
      {
        LaunchTemplateId: 'lt-0abc',
        VersionNumber: 3,
        LaunchTemplateData: { InstanceType: 't3.micro', ImageId: 'ami-01234', SecurityGroupIds: ['sg-web'] },
      },
    ],
  },
  'ecs:ListClusters': { clusterArns: [`${ARN}ecs:${REGION}:${ACCOUNT}:cluster/prod`] },
  'ecs:DescribeClusters': {
    clusters: [
      {
        clusterArn: `${ARN}ecs:${REGION}:${ACCOUNT}:cluster/prod`,
        clusterName: 'prod',
        status: 'ACTIVE',
        runningTasksCount: 1,
        activeServicesCount: 1,
        tags: [{ key: 'env', value: 'prod' }],
      },
    ],
  },
  'ecs:ListServices': { serviceArns: [`${ARN}ecs:${REGION}:${ACCOUNT}:service/prod/checkout`] },
  'ecs:DescribeServices': {
    services: [
      {
        serviceArn: `${ARN}ecs:${REGION}:${ACCOUNT}:service/prod/checkout`,
        serviceName: 'checkout',
        clusterArn: `${ARN}ecs:${REGION}:${ACCOUNT}:cluster/prod`,
        status: 'ACTIVE',
        desiredCount: 1,
        runningCount: 1,
        launchType: 'FARGATE',
        taskDefinition: TASK_DEFINITION_ARN,
        loadBalancers: [{ targetGroupArn: TG_ARN, containerName: 'checkout', containerPort: 8080 }],
        networkConfiguration: { awsvpcConfiguration: { subnets: ['subnet-private'], securityGroups: ['sg-web'] } },
        createdAt: '2026-01-03T10:00:00.000Z',
      },
    ],
  },
  'ecs:ListTasks': { taskArns: [`${ARN}ecs:${REGION}:${ACCOUNT}:task/prod/1a2b3c`] },
  'ecs:DescribeTasks': {
    tasks: [
      {
        taskArn: `${ARN}ecs:${REGION}:${ACCOUNT}:task/prod/1a2b3c`,
        clusterArn: `${ARN}ecs:${REGION}:${ACCOUNT}:cluster/prod`,
        taskDefinitionArn: TASK_DEFINITION_ARN,
        group: 'service:checkout',
        lastStatus: 'RUNNING',
        desiredStatus: 'RUNNING',
        launchType: 'FARGATE',
        availabilityZone: 'eu-west-1b',
        cpu: '256',
        memory: '512',
        attachments: [
          {
            type: 'ElasticNetworkInterface',
            status: 'ATTACHED',
            details: [
              { name: 'subnetId', value: 'subnet-private' },
              { name: 'networkInterfaceId', value: 'eni-web' },
            ],
          },
        ],
      },
    ],
  },
  'ecs:DescribeTaskDefinition': {
    taskDefinition: {
      taskDefinitionArn: TASK_DEFINITION_ARN,
      family: 'web',
      revision: 7,
      networkMode: 'awsvpc',
      containerDefinitions: [
        {
          name: 'checkout',
          image: 'checkout:1.2.3',
          environment: [
            { name: 'QUEUE_URL', value: QUEUE_URL },
            { name: 'AWS_SECRET', value: SECRET_ENV_VALUE },
          ],
        },
      ],
    },
  },
  'eks:ListClusters': { clusters: ['prod-eks'] },
  'eks:DescribeCluster': {
    cluster: {
      name: 'prod-eks',
      arn: `${ARN}eks:${REGION}:${ACCOUNT}:cluster/prod-eks`,
      version: '1.31',
      status: 'ACTIVE',
      endpoint: 'https://ABCDEF.gr7.eu-west-1.eks.amazonaws.com',
      resourcesVpcConfig: { vpcId: 'vpc-0a1b2c3d', subnetIds: ['subnet-private'], securityGroupIds: ['sg-web'] },
      identity: { oidc: { issuer: 'https://oidc.eks.eu-west-1.amazonaws.com/id/ABCDEF' } },
      createdAt: '2026-01-01T08:00:00.000Z',
      tags: { env: 'prod' },
    },
  },
  'eks:ListNodegroups': { nodegroups: ['workers'] },
  'eks:DescribeNodegroup': {
    nodegroup: {
      nodegroupName: 'workers',
      nodegroupArn: `${ARN}eks:${REGION}:${ACCOUNT}:nodegroup/prod-eks/workers/1a2b`,
      clusterName: 'prod-eks',
      status: 'ACTIVE',
      capacityType: 'ON_DEMAND',
      scalingConfig: { minSize: 1, maxSize: 3, desiredSize: 2 },
      instanceTypes: ['t3.medium'],
      subnets: ['subnet-private'],
      resources: { autoScalingGroups: [{ name: 'web-asg' }] },
      createdAt: '2026-01-01T09:00:00.000Z',
    },
  },
});
